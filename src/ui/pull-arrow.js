// Pull arrows: a single part is pulled out of (or back into) the assembly by dragging the arrow at the part. The
// distance is the part's own "pull" (mm) along its explode direction, on top of the slider for all parts.
// The arrow is drawn on a transparent canvas over the 3D view in screen pixels, so it keeps its size at any zoom,
// and picked by its distance on screen (the grab area is larger than what is drawn).
import * as THREE from 'three';
import { $, state, status } from './context.js';
import { pushEdit } from './history.js';
import { tl } from '../i18n.js';
import { camera, controls, renderer } from './scene.js';
import { applyExplode, DIR_NAMES, explodeCache, explodeTogether, setExplodeTogether } from './view.js';
import { updatePlanePreview } from './cut-plane.js';
import { setDownAt } from './pointer.js';

const LEN = 64, GRAB = 17; // pixels
const shapes = []; // per arrow: part, anchor and direction on screen, direction in the world
const drag = { part: null, c: null, u: null, s0: 0, pull0: 0, y0: 0, wpp: 1, axial: false };
const ray = new THREE.Raycaster();
let canvas = null, ctx = null, hover = -1, dirty = false;
const mode = () => $('explodeMode').value;

// Only the part the user chose has a handle, and choosing another part moves it there. Right after a cut the parts it
// pulled out show theirs as well, until a part is chosen; they keep it when pushed back to their start position.
function arrowParts() {
  if (mode() === 'plate' || state.parts.length < 2) return [];
  const sel = state.picked ? state.parts[state.selected] : null, ok = (p) => p && p.mesh && !p.hidden && p._pullDir && state.parts.includes(p);
  const list = explodeTogether || !state.fresh ? [sel] : [sel, ...state.parts.filter((p) => p.pull || p.pulledOut)];
  return list.filter((p, i, a) => ok(p) && a.indexOf(p) === i).slice(0, 6);
}
const box = new THREE.Box3(), mid = new THREE.Vector3(), sz = new THREE.Vector3();
const halfAlong = (size, v) => 0.5 * (Math.abs(v.x) * size[0] + Math.abs(v.y) * size[1] + Math.abs(v.z) * size[2]);
function toScreen(v) {
  const r = canvas.getBoundingClientRect(), q = v.clone().project(camera);
  return { x: (q.x + 1) / 2 * r.width, y: (1 - q.y) / 2 * r.height };
}
// Centre of the part's exit face, where the arrow starts: mean of the vertices within a thin slab at the far end along u.
function exitPoint(p, u, mid, sz) {
  const key = u.x.toFixed(3) + u.y.toFixed(3) + u.z.toFixed(3);
  if (!p._exit || p._exit.key !== key || p._exit.n !== p.m.pos.length) {
    const P = p.m.pos, step = Math.max(3, Math.floor(P.length / 3 / 60000) * 3);
    let mx = -Infinity, mn = Infinity;
    for (let i = 0; i < P.length; i += step) { const d = P[i] * u.x + P[i + 1] * u.y + P[i + 2] * u.z; if (d > mx) mx = d; if (d < mn) mn = d; }
    const lim = mx - 0.06 * (mx - mn); let n = 0, sx = 0, sy = 0, sz2 = 0;
    for (let i = 0; i < P.length; i += step) if (P[i] * u.x + P[i + 1] * u.y + P[i + 2] * u.z >= lim) { sx += P[i]; sy += P[i + 1]; sz2 += P[i + 2]; n++; }
    p._exit = { key, n: P.length, v: n ? new THREE.Vector3(sx / n, sy / n, sz2 / n) : null };
  }
  const q = p._exit.v; if (!q) return mid.clone().addScaledVector(u, halfAlong([sz.x, sz.y, sz.z], u));
  return q.clone().add(p.mesh.position);
}
// Screen geometry of one arrow: anchor on the part, direction on screen, world direction
function geometry(p) {
  const u = new THREE.Vector3(...p._pullDir);
  p.mesh.updateMatrixWorld(true); box.setFromObject(p.mesh); box.getCenter(mid); box.getSize(sz);
  const anchor = exitPoint(p, u, mid, sz);
  const h = Math.max(1, canvas.getBoundingClientRect().height);
  const wpp = (2 * camera.position.distanceTo(anchor) * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) / h;
  const A = toScreen(anchor), B = toScreen(anchor.clone().addScaledVector(u, 100 * wpp));
  let dx = B.x - A.x, dy = B.y - A.y; const l = Math.hypot(dx, dy), axial = l < 25; // looking almost along the arrow
  if (axial) { dx = 0; dy = -1; } else { dx /= l; dy /= l; }
  return { p, u, anchor, wpp, A, d: { x: dx, y: dy }, axial };
}
export function pullArrowsSync() {
  if (!canvas) return;
  shapes.length = 0;
  for (const p of arrowParts()) shapes.push(geometry(p));
  if (hover >= shapes.length) hover = -1;
  redraw();
}
function redraw() { if (dirty) return; dirty = true; requestAnimationFrame(draw); }

const accent = () => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#5aa2ff';
function draw() {
  dirty = false; if (!canvas) return;
  const r = canvas.getBoundingClientRect(), dpr = Math.min(devicePixelRatio || 1, 3);
  if (canvas.width !== Math.round(r.width * dpr) || canvas.height !== Math.round(r.height * dpr)) { canvas.width = Math.round(r.width * dpr); canvas.height = Math.round(r.height * dpr); }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, r.width, r.height);
  const col = accent();
  shapes.forEach((s, i) => {
    const hv = i === hover || drag.part === s.p;
    ctx.save(); ctx.translate(s.A.x, s.A.y); ctx.rotate(Math.atan2(s.d.y, s.d.x));
    drawHandle(col, hv);
    ctx.restore();
  });
}
const rgba = (hex, a) => { const n = parseInt(hex.replace('#', ''), 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`; };
function chevron(x, h, w) { ctx.beginPath(); ctx.moveTo(x - w, -h); ctx.lineTo(x, 0); ctx.lineTo(x - w, h); ctx.stroke(); }
// Round translucent handle with a fine double chevron, tethered to the part by a thin line and an anchor dot
function drawHandle(col, hv) {
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.strokeStyle = rgba(col, hv ? 0.9 : 0.55); ctx.lineWidth = 1.2; ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(LEN - 14, 0); ctx.stroke();
  ctx.fillStyle = rgba(col, 1); ctx.beginPath(); ctx.arc(0, 0, 3, 0, 7); ctx.fill();
  ctx.fillStyle = 'rgba(14,16,20,0.55)'; ctx.beginPath(); ctx.arc(LEN, 0, 14, 0, 7); ctx.fill();
  ctx.fillStyle = rgba(col, hv ? 0.4 : 0.18); ctx.beginPath(); ctx.arc(LEN, 0, 14, 0, 7); ctx.fill();
  ctx.strokeStyle = rgba(col, hv ? 1 : 0.8); ctx.lineWidth = 1.6; ctx.beginPath(); ctx.arc(LEN, 0, 14, 0, 7); ctx.stroke();
  ctx.strokeStyle = hv ? '#fff' : rgba(col, 1); ctx.lineWidth = 1.7; chevron(LEN - 1, 5, 4.5); chevron(LEN + 6, 5, 4.5);
}

// Position along the arrow's world line closest to the pointer ray (null when looking almost along the line)
function lineParam(e, c, u) {
  const r = renderer.domElement.getBoundingClientRect();
  ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
  const d = ray.ray.direction, w0 = c.clone().sub(ray.ray.origin), b = u.dot(d), den = 1 - b * b;
  if (den < 0.02) return null;
  return (b * d.dot(w0) - u.dot(w0)) / den;
}
// Arrow under the pointer: distance to the drawn segment (handle included)
function arrowAt(e) {
  const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
  let best = -1, bd = GRAB;
  shapes.forEach((s, i) => {
    const ex = s.A.x + s.d.x * (LEN + 6), ey = s.A.y + s.d.y * (LEN + 6), vx = ex - s.A.x, vy = ey - s.A.y;
    const t = Math.max(0, Math.min(1, ((x - s.A.x) * vx + (y - s.A.y) * vy) / (vx * vx + vy * vy)));
    const dd = Math.hypot(x - (s.A.x + vx * t), y - (s.A.y + vy * t));
    if (dd < bd) { bd = dd; best = i; }
  });
  return best;
}
// Test helper: screen position of the middle of each arrow, its direction on screen and the index of its part
export function arrowScreens() {
  const r = canvas.getBoundingClientRect();
  return shapes.map((s) => ({ i: state.parts.indexOf(s.p), x: r.left + s.A.x + s.d.x * LEN * 0.5, y: r.top + s.A.y + s.d.y * LEN * 0.5, dx: s.d.x, dy: s.d.y, pull: s.p.pull || 0 }));
}
let lastDown = null; // the last press on a handle, for the double click
// Next direction for a part by hand. One step in the undo history, saved with the project.
export function cycleDirection(p) {
  pushEdit(tl('Richtung eines Teils'));
  p.dirMode = ((p.dirMode || 0) + 1) % DIR_NAMES.length; p.pull = 0;
  explodeCache.key = null; applyExplode(); updatePlanePreview(); pullArrowsSync();
  status(tl('Richtung von {name}: {dir}. Doppelklick auf den Griff schaltet weiter.', { name: p.name, dir: tl(DIR_NAMES[p.dirMode]) }), 'info');
}
// Wire up event handlers; called once from app.js
export function setupPullArrows() {
  const el = renderer.domElement;
  canvas = document.createElement('canvas'); canvas.id = 'pullArrows';
  canvas.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none;z-index:1';
  el.parentElement.appendChild(canvas); ctx = canvas.getContext('2d');
  new ResizeObserver(() => pullArrowsSync()).observe(el.parentElement);
  controls.addEventListener('change', () => { if (shapes.length) pullArrowsSync(); });
  // On the window in the capture phase: the handle wins over the handlers of every tool, also when the model is behind it
  window.addEventListener('pointerdown', (e) => {
    if (e.target !== el || e.button !== 0 || state.working || !shapes.length) return;
    const i = arrowAt(e); if (i < 0) return;
    // Double click on the handle: the next direction for this part (automatic, then along each axis of the model)
    const now = performance.now(), last = lastDown; lastDown = { t: now, p: shapes[i].p, x: e.clientX, y: e.clientY };
    if (!e.ctrlKey && last && last.p === shapes[i].p && now - last.t < (window.__dblClickMs || 500) && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 6) {
      lastDown = null; cycleDirection(shapes[i].p); e.stopImmediatePropagation(); return;
    }
    const s = shapes[i], c = s.anchor.clone(), pr = lineParam(e, c, s.u);
    // Pulling from "together": only this part (with what is attached to it) leaves, everything else stays in place
    if (explodeTogether) { for (const q of state.parts) q.pull = 0; $('explode').value = 0; setExplodeTogether(false); applyExplode(); }
    drag.part = s.p; drag.c = c; drag.u = s.u.clone(); drag.s0 = pr; drag.axial = pr === null; drag.y0 = e.clientY; drag.wpp = s.wpp; drag.pull0 = Math.max(s.p.pull || 0, -(s.p._pullUnit || 0) * Number($('explode').value));
    controls.enabled = false; setDownAt(null); el.setPointerCapture(e.pointerId); e.stopImmediatePropagation(); redraw();
  }, true);
  el.addEventListener('pointermove', (e) => {
    if (!drag.part) {
      if (!shapes.length) return;
      const i = arrowAt(e); if (i !== hover) { hover = i; el.style.cursor = i >= 0 ? 'grab' : ''; redraw(); }
      return;
    }
    el.style.cursor = 'grabbing';
    if (lastDown && Math.hypot(e.clientX - lastDown.x, e.clientY - lastDown.y) > 6) lastDown = null; // a drag is no double click
    let d;
    if (drag.axial) d = (drag.y0 - e.clientY) * drag.wpp; // looking along the arrow: pointer up = further out
    else { const s = lineParam(e, drag.c, drag.u); if (s === null) return; d = s - drag.s0; }
    drag.part.pull = Math.min((state.modelDiag || 100) * 0.8, Math.max(-(drag.part._pullUnit || 0) * Number($('explode').value), drag.pull0 + d)); if (drag.part.pull !== drag.pull0) lastDown = null; // a part that was pulled is no double click
    applyExplode(); updatePlanePreview();
  }, true);
  const end = () => { if (!drag.part) return; drag.part = null; controls.enabled = true; el.style.cursor = ''; redraw(); };
  el.addEventListener('pointerup', end, true); el.addEventListener('pointercancel', end, true);
}
