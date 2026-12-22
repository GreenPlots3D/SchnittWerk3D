// Handles for the depth limit of a closed contour: two dots in the 3D view on the view axis through the middle of
// the contour, one at the front end of the cutting tool and one at its back end. Dragging them sets the offset
// behind the front of the model and the depth. They are drawn on a transparent canvas over the 3D view in screen
// pixels. During a drag the tool shown is only stretched along the view axis (no computation, so it follows the
// pointer smoothly); on release the panel fields are set and the exact preview is computed again.
import * as THREE from 'three';
import { $, fmt, state } from './context.js';
import { camera, controls, renderer, requestRender } from './scene.js';
import { setDownAt } from './pointer.js';
import { tl } from '../i18n.js';

const R_DOT = 6, GRAB = 11; // pixels
const MIN_DEPTH = 0.5; // mm
let canvas = null, ctx = null, dirty = false, hover = null;
let it = null; // { V, c, lim, off, objs }
const drag = { kind: '', lo0: 0, hi0: 0, lo: 0, hi: 0, t0: 0 };
const ray = new THREE.Raycaster();
let onCommit = null;

const v3 = (a) => new THREE.Vector3(a[0], a[1], a[2]);
// World position of the point on the axis at view depth w
function axisPoint(w) {
  const { V, c, off } = it;
  return v3(V.u).multiplyScalar(c[0]).addScaledVector(v3(V.v), c[1]).addScaledVector(v3(V.w), w).add(off);
}
function toScreen(p) {
  const r = canvas.getBoundingClientRect(), q = p.clone().project(camera);
  return { x: (q.x + 1) / 2 * r.width, y: (1 - q.y) / 2 * r.height, back: q.z > 1 };
}
const ends = () => (drag.kind ? { lo: drag.lo, hi: drag.hi } : { lo: it.lim.lo, hi: it.lim.hi });
function handles() {
  const e = ends();
  return [{ kind: 'hi', s: toScreen(axisPoint(e.hi)) }, { kind: 'lo', s: toScreen(axisPoint(e.lo)) }];
}

// Called by the contour preview with the slab shown (V: view frame, c: middle of the contour in the view,
// lim: {lo, hi, front}, off: offset of the part, objs: preview objects that follow a drag)
export function setDepthHandles(item) { it = item; hover = null; drag.kind = ''; redraw(); }
export function clearDepthHandles() { if (!it) return; it = null; hover = null; drag.kind = ''; redraw(); }
// Called once by the contour module: what to do with the new offset and depth after a drag
export function onDepthCommit(fn) { onCommit = fn; }

const active = () => it && state.mode === 'contour' && !state.working && $('closed').checked && $('depthOn').checked;
// Looking (almost) along the view axis both ends lie on top of each other and cannot be told apart: no handles then
function alongAxis() { const [a, b] = handles(); return Math.hypot(a.s.x - b.s.x, a.s.y - b.s.y) < 2 * R_DOT + 6; }
function redraw() { if (dirty || !canvas) return; dirty = true; requestAnimationFrame(draw); }
const cssVar = (n, d) => getComputedStyle(document.documentElement).getPropertyValue(n).trim() || d;
function draw() {
  dirty = false; if (!canvas) return;
  const r = canvas.getBoundingClientRect(), dpr = Math.min(devicePixelRatio || 1, 3);
  if (canvas.width !== Math.round(r.width * dpr) || canvas.height !== Math.round(r.height * dpr)) { canvas.width = Math.round(r.width * dpr); canvas.height = Math.round(r.height * dpr); }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, r.width, r.height);
  if (!active() || (!drag.kind && alongAxis())) return;
  const cut = cssVar('--cut', '#ff7043'), [a, b] = handles(), e = ends();
  // dashed line between the ends and the depth written beside it
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.4; ctx.setLineDash([4, 3]);
  ctx.beginPath(); ctx.moveTo(a.s.x, a.s.y); ctx.lineTo(b.s.x, b.s.y); ctx.stroke(); ctx.setLineDash([]);
  for (const h of [a, b]) {
    const hv = (hover && hover.kind === h.kind) || drag.kind === h.kind;
    ctx.beginPath(); ctx.arc(h.s.x, h.s.y, R_DOT, 0, 7);
    ctx.fillStyle = '#fff'; ctx.fill(); ctx.lineWidth = hv ? 2.6 : 1.8; ctx.strokeStyle = hv ? cut : 'rgba(14,16,20,0.85)'; ctx.stroke();
  }
  const mx = (a.s.x + b.s.x) / 2, my = (a.s.y + b.s.y) / 2;
  const txt = tl('Tiefe {d} mm', { d: fmt(e.hi - e.lo, 1) });
  ctx.font = '12px ' + cssVar('--font-mono', 'monospace');
  const tw = ctx.measureText(txt).width;
  ctx.fillStyle = 'rgba(14,16,20,0.82)'; ctx.fillRect(mx + 12, my - 10, tw + 10, 20);
  ctx.strokeStyle = cut; ctx.lineWidth = 1; ctx.strokeRect(mx + 12.5, my - 9.5, tw + 9, 19);
  ctx.fillStyle = '#e9edf2'; ctx.fillText(txt, mx + 17, my + 4);
}
function handleAt(e) {
  if (!active() || alongAxis()) return null;
  const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
  let best = null, bd = GRAB;
  for (const h of handles()) { const d = Math.hypot(x - h.s.x, y - h.s.y); if (d < bd) { bd = d; best = h; } }
  return best;
}
// View depth w of the point on the axis closest to the pointer ray (null when looking along the axis)
function axisDepth(e) {
  const r = renderer.domElement.getBoundingClientRect();
  ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
  const d = ray.ray.direction, o = ray.ray.origin, p0 = axisPoint(0), a = v3(it.V.w);
  const b = a.dot(d), den = 1 - b * b; if (den < 0.02) return null;
  const w0 = p0.clone().sub(o);
  return (b * w0.dot(d) - w0.dot(a)) / den;
}
// Shown tool stretched along the view axis from the slab at drag start to the current one
const mF = new THREE.Matrix4(), mL = new THREE.Matrix4(), mT = new THREE.Matrix4();
function followDrag() {
  const { V, off } = it, k = (drag.hi - drag.lo) / Math.max(drag.hi0 - drag.lo0, 1e-6);
  mF.makeBasis(v3(V.u), v3(V.v), v3(V.w));
  mL.makeTranslation(0, 0, -drag.lo0).premultiply(mT.makeScale(1, 1, k)).premultiply(mT.makeTranslation(0, 0, drag.lo));
  const G = mF.clone().multiply(mL).multiply(mF.clone().invert()).premultiply(mT.makeTranslation(off.x, off.y, off.z));
  for (const o of it.objs) { o.matrixAutoUpdate = false; o.matrix.copy(G); o.matrixWorldNeedsUpdate = true; }
  requestRender();
}
const r01 = (x) => Math.round(x * 10) / 10;
// Offset and depth for the current drag, rounded to tenths of a millimetre like the fields
function dragValues() {
  const offset = Math.max(0, r01(it.lim.front - drag.hi));
  const depth = Math.max(MIN_DEPTH, r01(drag.hi - drag.lo));
  return { offset, depth };
}
// Test helper: screen positions of the handles
export function depthHandleScreens() {
  if (!active() || alongAxis()) return [];
  const r = canvas.getBoundingClientRect();
  return handles().map((h) => ({ kind: h.kind, x: r.left + h.s.x, y: r.top + h.s.y }));
}
// Wire up event handlers; called once from app.js
export function setupContourDepth() {
  const el = renderer.domElement;
  canvas = document.createElement('canvas'); canvas.id = 'depthHandles';
  canvas.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none;z-index:2';
  el.parentElement.appendChild(canvas); ctx = canvas.getContext('2d');
  new ResizeObserver(() => redraw()).observe(el.parentElement);
  controls.addEventListener('change', () => { if (it) redraw(); });
  // On the window in the capture phase: a handle wins over the orbit controls and the tools
  window.addEventListener('pointerdown', (e) => {
    if (e.target !== el || e.button !== 0) return;
    const h = handleAt(e); if (!h) return;
    const w = axisDepth(e); if (w == null) return;
    Object.assign(drag, { kind: h.kind, lo0: it.lim.lo, hi0: it.lim.hi, lo: it.lim.lo, hi: it.lim.hi, t0: w - (h.kind === 'hi' ? it.lim.hi : it.lim.lo) });
    controls.enabled = false; setDownAt(null); el.setPointerCapture(e.pointerId); e.stopImmediatePropagation(); redraw();
  }, true);
  el.addEventListener('pointermove', (e) => {
    if (!drag.kind) {
      const h = handleAt(e), same = h && hover && h.kind === hover.kind;
      if (!same && (h || hover)) { hover = h; el.style.cursor = h ? 'grab' : ''; redraw(); }
      return;
    }
    e.stopImmediatePropagation();
    const w = axisDepth(e); if (w == null) return;
    const t = w - drag.t0;
    // the front end may not go in front of the model's front; the ends keep at least MIN_DEPTH apart
    if (drag.kind === 'hi') drag.hi = Math.max(drag.lo + MIN_DEPTH, Math.min(it.lim.front, t));
    else drag.lo = Math.min(drag.hi - MIN_DEPTH, t);
    followDrag(); el.style.cursor = 'grabbing'; redraw();
  }, true);
  const end = () => {
    if (!drag.kind) return;
    const moved = drag.lo !== drag.lo0 || drag.hi !== drag.hi0, v = dragValues();
    drag.kind = ''; controls.enabled = true; el.style.cursor = '';
    if (moved && onCommit) onCommit(v.offset, v.depth);
    redraw();
  };
  el.addEventListener('pointerup', end, true); el.addEventListener('pointercancel', end, true);
}
