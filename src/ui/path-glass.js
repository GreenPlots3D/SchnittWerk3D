// Path tool, see-through view: the model turns glassy and clicks and drags reach through it. Without it an arm or
// a jacket in front hides the line behind it. The point is not put on whatever surface lies first under the
// pointer but on the front-facing surface that lies closest to the line already drawn (the line is the best hint
// of which layer is meant). Points and line pieces that face away from the camera cannot be grabbed.
import * as THREE from 'three';
import { $, state, status } from './context.js';
import { reg, topoOf } from './region-tool.js';
import { camera, renderer } from './scene.js';
import { ray, fastIntersect } from './pointer.js';
import { pathGlass, pathGlassWanted } from './stub-ghost.js';
import { topoNormals } from './region-preview.js';
import { otherAnchors } from './wand-path.js';
import { updatePlanePreview } from './cut-plane.js';
import { updateHint } from './modes.js';
import { tl } from '../i18n.js';

const MAX_LAYERS = 16;
let lastPick = null; // test helper: layers of the last pick and the chosen one

// Part coordinates of the line and its points: what "the right layer" is measured against
function reference(part, T) {
  const L = reg.lasso, out = [];
  for (const s of L.segs) {
    if (!s || !s.length) continue;
    const step = Math.max(1, s.length >> 4);
    for (let k = 0; k < s.length; k += step) out.push(T.pos[s[k] * 3], T.pos[s[k] * 3 + 1], T.pos[s[k] * 3 + 2]);
    const e = s[s.length - 1]; out.push(T.pos[e * 3], T.pos[e * 3 + 1], T.pos[e * 3 + 2]);
  }
  for (const q of L.pts) out.push(q.p[0], q.p[1], q.p[2]);
  out.push(...otherAnchors());
  return out;
}
const nearest = (ref, p) => {
  let best = Infinity;
  for (let i = 0; i < ref.length; i += 3) { const d = (ref[i] - p.x) ** 2 + (ref[i + 1] - p.y) ** 2 + (ref[i + 2] - p.z) ** 2; if (d < best) best = d; }
  return Math.sqrt(best);
};
const camLocal = (part) => part.mesh.worldToLocal(camera.position.clone());

// Like hitAt, but through the glass: the surface layer along the ray that belongs to the line
export function glassHit(e) {
  const part = state.parts[reg.partIdx];
  if (!part || !part.mesh || !part.mesh.visible) return null;
  const r = renderer.domElement.getBoundingClientRect();
  ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
  const obj = part.pick || part.mesh, T = topoOf(part), eps = Math.max(T.refLen * 0.02, 1e-4);
  const layers = [];
  let from = 0, lastFace = -1;
  for (let i = 0; i < MAX_LAYERS; i++) {
    const h = fastIntersect(ray.ray, [obj], from);
    if (!h) break;
    if (h.faceIndex !== lastFace) layers.push(h);
    lastFace = h.faceIndex; from = h.distance + eps;
  }
  if (!layers.length) { lastPick = null; return null; }
  const front = layers.filter((h) => h.face.normal.dot(ray.ray.direction) < 0);
  const cand = front.length ? front : layers;
  let pick = cand[0];
  const ref = reference(part, T);
  if (ref.length && cand.length > 1) {
    const off = part.mesh.position;
    let bd = Infinity;
    for (const h of cand) { const d = nearest(ref, h.point.clone().sub(off)); if (d < bd) { bd = d; pick = h; } }
  }
  lastPick = { layers: layers.length, front: front.length, chosen: layers.indexOf(pick), dist: pick.distance };
  return pick;
}

// Does the point (part coordinates, nearest vertex v) face the camera? Only used while the glass view is on.
export function facesCamera(part, T, p, v) {
  if (v === undefined || v < 0) return true;
  const vn = topoNormals(T), c = camLocal(part);
  return vn[v * 3] * (c.x - p[0]) + vn[v * 3 + 1] * (c.y - p[1]) + vn[v * 3 + 2] * (c.z - p[2]) > 0;
}

export function glassOn() { return pathGlassWanted(); }
export function pickState() { return lastPick; }

export function setPathGlass(on, quiet = false) {
  pathGlass.on = !!on;
  const c = $('pathGlass'); if (c) c.checked = pathGlass.on;
  updatePlanePreview(); updateHint();
  if (!quiet && state.mode === 'region' && reg.tool === 'path') {
    if (pathGlass.on) status(tl('Durchblick an: Punkte setzen und ziehen geht durch das Glas auf die Fläche an der Linie.'), 'info');
  }
}

export function setupPathGlass() {
  const c = $('pathGlass'); if (!c) return;
  c.onchange = () => setPathGlass(c.checked);
  window.addEventListener('keydown', (e) => {
    if (e.key.toLowerCase() !== 'x' || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target.closest && e.target.closest('input, select, textarea')) return;
    if (state.mode !== 'region' || reg.tool !== 'path') return;
    e.preventDefault(); setPathGlass(!pathGlass.on);
  });
}
