// Plane cut: plane from the panel and live preview
import * as THREE from 'three';
import * as C from '../core.js';
import { $, fmt, state } from './context.js';
import { renderJointPreview } from './joint-tool.js';
import { previewGroup } from './scene.js';
import { renderTextPreview } from './modeling.js';
import { cur } from './parts.js';
import { contourToolPreviewAsync } from './contour.js';
import { clearDepthHandles } from './contour-depth.js';
import { renderSuggestionPreview } from './suggest.js';
import { activeOverlay, renderRegionPreview } from './region-preview.js';
import { pathGlassWanted, recutGhost, setStubGhost } from './stub-ghost.js';
import { clearStubHandles } from './stub-handles.js';

export function planeNormal() {
  const axis = document.querySelector('input[name=axis]:checked').value;
  const w = axis === 'x' ? [1, 0, 0] : axis === 'y' ? [0, 1, 0] : [0, 0, 1];
  const b = C.basisFromW(w);
  const a = (Number($('tiltA').value) * Math.PI) / 180, c = (Number($('tiltB').value) * Math.PI) / 180;
  return [0, 1, 2].map((k) => b.w[k] * Math.cos(a) * Math.cos(c) + b.u[k] * Math.sin(a) * Math.cos(c) + b.v[k] * Math.sin(c));
}
function planeRange(m, n) {
  const b = C.bbox(m);
  let lo = Infinity, hi = -Infinity;
  for (const x of [b.min[0], b.max[0]]) for (const y of [b.min[1], b.max[1]]) for (const z of [b.min[2], b.max[2]]) {
    const d = x * n[0] + y * n[1] + z * n[2]; lo = Math.min(lo, d); hi = Math.max(hi, d);
  }
  return [lo, hi];
}
export function planeOffset() {
  if (state.flat && state.flat.part === cur()) return state.flat.off; // flatten bottom: exact height
  const n = planeNormal();
  const [lo, hi] = planeRange(cur().m, n);
  return lo + ((hi - lo) * Number($('planePos').value)) / 1000;
}

export function clearPreview() {
  if (activeOverlay) activeOverlay.mesh.visible = false;
  previewGroup.traverse((o) => { if (o.geometry && !o.userData.sharedGeometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
  previewGroup.clear();
  setStubGhost(pathGlassWanted());
  clearStubHandles();
  clearDepthHandles();
}
// Positions of connectors placed by hand before a plane cut (older projects); new cuts place none
export let planePinCache = { key: '', pins: [] };
export function updatePlanePreview() {
  clearPreview();
  if (!state.parts.length) return;
  const p = cur();
  if (state.mode === 'pick') { renderSuggestionPreview(); return; }
  if (state.mode === 'region') { renderRegionPreview(); recutGhost(); return; }
  if (state.mode === 'joint') { renderJointPreview(); return; }
  if (state.mode === 'text') { renderTextPreview(); return; }
  if (state.mode === 'xform' && !(state.flat && state.flat.part === p)) return;
  if (state.mode === 'plane' || state.mode === 'xform') {
    const n = planeNormal(), off = planeOffset();
    $('planePosVal').textContent = fmt(off) + ' mm';
    const b = C.bbox(p.m);
    const cen = new THREE.Vector3((b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2);
    const nv = new THREE.Vector3(...n);
    const o = cen.clone().addScaledVector(nv, off - cen.dot(nv));
    const s = Math.hypot(...b.size) * 1.1;
    const pg = new THREE.PlaneGeometry(s, s);
    const mat = new THREE.MeshBasicMaterial({ color: 0xff5a36, transparent: true, opacity: 0.28, side: THREE.DoubleSide, depthWrite: false });
    const pm = new THREE.Mesh(pg, mat);
    pm.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), nv);
    pm.position.copy(o).add(p.mesh.position);
    const edge = new THREE.LineSegments(new THREE.EdgesGeometry(pg), new THREE.LineBasicMaterial({ color: 0xff5a36 }));
    edge.quaternion.copy(pm.quaternion); edge.position.copy(pm.position);
    pm.userData.planeMesh = true;
    previewGroup.add(pm, edge);
  } else {
    if (state.pts.length < 2 && !(state.pts.length >= 3 && $('closed').checked)) return;
    if ($('closed').checked && state.pts.length < 3) return;
    contourToolPreviewAsync(p, state.pts, $('closed').checked);
  }
}

// Wire up event handlers and initial state; called once from app.js
export function setupCutPlane() {
  ['tiltA', 'tiltB', 'planePos'].forEach((id) => ($(id).oninput = () => { state.flat = null; $(id + 'Val') && ($(id + 'Val').textContent = $(id).value + '°'); updatePlanePreview(); }));
  document.querySelectorAll('input[name=axis]').forEach((r) => (r.onchange = () => { state.flat = null; $('tiltA').value = 0; $('tiltB').value = 0; $('tiltAVal').textContent = '0°'; $('tiltBVal').textContent = '0°'; updatePlanePreview(); }));
}
