// Handles for a rounded-rectangle stub of a straight cut: drag the middle to move it, the side handles to set
// width and height, and the round handle beyond the top edge to turn it. They are drawn on a transparent canvas
// over the 3D view in screen pixels (fixed size at any zoom) while the stub settings are open. During a drag the
// stub already shown is only moved, stretched or turned (no computation, so it follows the pointer smoothly);
// on release the exact stub is worked out again in the background and replaces it. Typing a size, turn or offset
// moves the shown stub the same way at once.
import * as THREE from 'three';
import { $, state } from './context.js';
import { camera, controls, renderer, requestRender } from './scene.js';
import { setDownAt } from './pointer.js';
import { stubGhostWanted } from './stub-ghost.js';
import { tl } from '../i18n.js';

const R_DOT = 6, GRAB = 11, ROT_GAP = 30; // pixels
let canvas = null, ctx = null, dirty = false, hover = null;
let items = []; // per stub: frame, place, offset of the part
let afterDrag = null; // result of the exact stub that came back during a drag
const drag = { it: null, kind: '', p0: null, c0: null, w0: 0, h0: 0, rot0: 0, a0: 0 };
const ray = new THREE.Raycaster();

const v3 = (a) => new THREE.Vector3(a[0], a[1], a[2]);
// World position of a point of the stub frame (x along u, y along v, z along w)
function world(it, x, y, z = it.P.z) {
  const S = it.S;
  return new THREE.Vector3(S.origin[0] + S.u[0] * x + S.v[0] * y + S.w[0] * z, S.origin[1] + S.u[1] * x + S.v[1] * y + S.w[1] * z, S.origin[2] + S.u[2] * x + S.v[2] * y + S.w[2] * z).add(it.off);
}
function toScreen(p) {
  const r = canvas.getBoundingClientRect(), q = p.clone().project(camera);
  return { x: (q.x + 1) / 2 * r.width, y: (1 - q.y) / 2 * r.height, back: q.z > 1 };
}
// Axes of the rectangle in the stub frame: along the width and along the height
function axes(P) {
  const a = Math.atan2(P.ax[1], P.ax[0]) + (P.rot * Math.PI) / 180;
  return { e: [Math.cos(a), Math.sin(a)], f: [-Math.sin(a), Math.cos(a)] };
}
// Outline of the rounded rectangle (same shape as the cut) and the handle positions, in the stub frame
function outline(P) {
  if (P.oval) { const { e, f } = axes(P), pts = []; for (let k = 0; k < 40; k++) { const t = (2 * Math.PI * k) / 40, x = (P.w / 2) * Math.cos(t), y = (P.h / 2) * Math.sin(t); pts.push([P.c[0] + x * e[0] + y * f[0], P.c[1] + x * e[1] + y * f[1]]); } return pts; }
  const { e, f } = axes(P), rc = 0.15 * Math.min(P.w, P.h), hx = P.w / 2 - rc, hy = P.h / 2 - rc, pts = [];
  for (const [qx, qy, a0] of [[hx, hy, 0], [-hx, hy, 90], [-hx, -hy, 180], [hx, -hy, 270]])
    for (let k = 0; k <= 6; k++) { const t = ((a0 + 15 * k) * Math.PI) / 180, x = qx + rc * Math.cos(t), y = qy + rc * Math.sin(t); pts.push([P.c[0] + x * e[0] + y * f[0], P.c[1] + x * e[1] + y * f[1]]); }
  return pts;
}
function handles(it) {
  const P = it.P, { e, f } = axes(P), at = (s, t) => [P.c[0] + e[0] * s + f[0] * t, P.c[1] + e[1] * s + f[1] * t];
  const list = [
    { kind: 'move', q: at(0, 0) }, { kind: 'w', q: at(P.w / 2, 0) }, { kind: 'w', q: at(-P.w / 2, 0) },
    { kind: 'h', q: at(0, P.h / 2) }, { kind: 'h', q: at(0, -P.h / 2) },
  ];
  const s = list.map((h) => ({ ...h, s: toScreen(world(it, h.q[0], h.q[1])) }));
  // the turn handle sits a fixed distance on screen beyond the top edge
  const top = s[3].s, mid = s[0].s, dx = top.x - mid.x, dy = top.y - mid.y, l = Math.hypot(dx, dy) || 1;
  s.push({ kind: 'rot', s: { x: top.x + (dx / l) * ROT_GAP, y: top.y + (dy / l) * ROT_GAP }, from: top });
  return s;
}

// Called when the preview is cleared
export function clearStubHandles() { afterDrag = null; if (!items.length) return; items = []; hover = null; drag.it = null; redraw(); }
// Called by the preview for a stub with a rectangle place (S: stub frame and place, off: offset of the part)
export function addStubHandle(S, off, objs = []) {
  if (!S || !S.place) return;
  items.push({ S, P: { ...S.place, c: [...S.place.c] }, off: off.clone(), objs });
  // a limited offset: the fields show where the stub really is, not the larger offset asked for (else the next
  // drag or edit starts from a place the stub never reached)
  if (S.shiftLimited && S.place.t0 && items.length === 1) {
    const f = shiftFields(S, [S.place.c[0] - S.place.t0[0], S.place.c[1] - S.place.t0[1]]);
    if (f) { $('cutShiftS').value = String(r01(f[0])); $('cutShiftV').value = String(r01(f[1])); }
  }
  // a value typed while this stub was being worked out is shown at once as well
  if (items.length === 1) stubFollowFields();
  redraw();
}
// Shown stub (body and edges) moved, stretched and turned from the place it was worked out for to the rectangle
// now set. Always measured from that place (S.place), never from the start of a drag: a second drag or an edit
// made before the exact stub has come back would otherwise start from the wrong shape.
const mF = new THREE.Matrix4(), mL = new THREE.Matrix4(), mT = new THREE.Matrix4();
function followDrag(it) {
  const S = it.S, B = S.place, P = it.P, a0 = Math.atan2(B.ax[1], B.ax[0]) + (B.rot * Math.PI) / 180, a1 = Math.atan2(P.ax[1], P.ax[0]) + (P.rot * Math.PI) / 180;
  mF.makeBasis(v3(S.u), v3(S.v), v3(S.w)).setPosition(v3(S.origin));
  mL.makeTranslation(-B.c[0], -B.c[1], 0)
    .premultiply(mT.makeRotationZ(-a0)).premultiply(mT.makeScale(P.w / B.w, P.h / B.h, 1))
    .premultiply(mT.makeRotationZ(a1)).premultiply(mT.makeTranslation(P.c[0], P.c[1], 0));
  const G = mF.clone().multiply(mL).multiply(mF.clone().invert()).premultiply(mT.makeTranslation(it.off.x, it.off.y, it.off.z));
  for (const o of it.objs) { o.matrixAutoUpdate = false; o.matrix.copy(G); o.matrixWorldNeedsUpdate = true; }
  requestRender();
}
const active = () => items.length && !state.working && stubGhostWanted() && ($('cutShape').value === 'rect' || $('cutShape').value === 'round');
function redraw() { if (dirty || !canvas) return; dirty = true; requestAnimationFrame(draw); }
const accent = () => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#5aa2ff';
function draw() {
  dirty = false; if (!canvas) return;
  const r = canvas.getBoundingClientRect(), dpr = Math.min(devicePixelRatio || 1, 3);
  if (canvas.width !== Math.round(r.width * dpr) || canvas.height !== Math.round(r.height * dpr)) { canvas.width = Math.round(r.width * dpr); canvas.height = Math.round(r.height * dpr); }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, r.width, r.height);
  if (!active()) return;
  const col = accent();
  for (const it of items) {
    const ol = outline(it.P), pts = ol.map((q) => toScreen(world(it, q[0], q[1])));
    // while dragging: where the stub may sit (light green), and a red outline with the reason where it may not
    let out = false;
    if (drag.it === it && it.P.allowed) {
      ctx.fillStyle = 'rgba(80,220,120,0.22)'; ctx.strokeStyle = 'rgba(80,220,120,0.8)'; ctx.lineWidth = 1;
      ctx.beginPath();
      for (const ring of it.P.allowed) ring.forEach((q, i) => { const s = toScreen(world(it, q[0], q[1])); if (i) ctx.lineTo(s.x, s.y); else ctx.moveTo(s.x, s.y); });
      ctx.closePath(); ctx.fill('evenodd'); ctx.stroke();
      out = !ol.every((q) => inside(it.P.allowed, q));
    }
    ctx.lineJoin = 'round'; ctx.strokeStyle = out ? '#ff5a5a' : '#fff'; ctx.lineWidth = 1.6; ctx.setLineDash(drag.it === it ? [] : [5, 4]);
    ctx.beginPath(); pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))); ctx.closePath(); ctx.stroke(); ctx.setLineDash([]);
    if (out) {
      const m = toScreen(world(it, it.P.c[0], it.P.c[1])), msg = tl('Hier zu wenig Material um den Stummel (Oberfläche oder Hohlraum zu nah): er bleibt an der nächsten passenden Stelle.');
      ctx.font = '12px system-ui, sans-serif'; const tw = Math.min(ctx.measureText(msg).width, 420);
      ctx.fillStyle = 'rgba(14,16,20,0.85)'; ctx.fillRect(m.x + 14, m.y + 14, tw + 12, 22);
      ctx.fillStyle = '#ffb4b4'; ctx.fillText(msg, m.x + 20, m.y + 29, 420);
    }
    for (const h of handles(it)) {
      const hv = hover && hover.it === it && hover.kind === h.kind && (!hover.h || hover.h === h.q) || (drag.it === it && drag.kind === h.kind);
      if (h.kind === 'rot') { ctx.strokeStyle = 'rgba(255,255,255,0.7)'; ctx.lineWidth = 1.2; ctx.beginPath(); ctx.moveTo(h.from.x, h.from.y); ctx.lineTo(h.s.x, h.s.y); ctx.stroke(); }
      ctx.fillStyle = h.kind === 'move' ? 'rgba(14,16,20,0.6)' : '#fff';
      ctx.strokeStyle = hv ? col : 'rgba(14,16,20,0.85)'; ctx.lineWidth = hv ? 2.4 : 1.4;
      ctx.beginPath();
      if (h.kind === 'w' || h.kind === 'h') ctx.rect(h.s.x - R_DOT + 1, h.s.y - R_DOT + 1, 2 * R_DOT - 2, 2 * R_DOT - 2);
      else ctx.arc(h.s.x, h.s.y, h.kind === 'move' ? R_DOT + 2 : R_DOT, 0, 7);
      ctx.fill(); ctx.stroke();
      if (h.kind === 'move') { ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.4; ctx.beginPath(); ctx.moveTo(h.s.x - 4, h.s.y); ctx.lineTo(h.s.x + 4, h.s.y); ctx.moveTo(h.s.x, h.s.y - 4); ctx.lineTo(h.s.x, h.s.y + 4); ctx.stroke(); }
      if (h.kind === 'rot') { ctx.strokeStyle = 'rgba(14,16,20,0.85)'; ctx.lineWidth = 1.3; ctx.beginPath(); ctx.arc(h.s.x, h.s.y, 3, 0.4, 5.2); ctx.stroke(); }
    }
  }
}
// Point in the allowed area (rings with even-odd filling, as the area may have holes)
function inside(rings, q) {
  let c = false;
  for (const r of rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const a = r[i], b = r[j];
    if ((a[1] > q[1]) !== (b[1] > q[1]) && q[0] < ((b[0] - a[0]) * (q[1] - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
}
// Handle under the pointer (the turn and side handles win over the middle)
function handleAt(e) {
  if (!active()) return null;
  const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
  let best = null, bd = GRAB;
  for (const it of items) for (const h of handles(it)) {
    const d = Math.hypot(x - h.s.x, y - h.s.y) + (h.kind === 'move' ? 2 : 0);
    if (d < bd) { bd = d; best = { it, kind: h.kind, h: h.q }; }
  }
  return best;
}
// Pointer on the plane of the rectangle, in the stub frame (null when looking along the plane)
function planePoint(e, it) {
  const r = renderer.domElement.getBoundingClientRect();
  ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
  const n = v3(it.S.w), p0 = world(it, 0, 0), den = n.dot(ray.ray.direction);
  if (Math.abs(den) < 0.05) return null;
  const t = p0.clone().sub(ray.ray.origin).dot(n) / den; if (t < 0) return null;
  const q = ray.ray.origin.clone().addScaledVector(ray.ray.direction, t).sub(it.off).sub(v3(it.S.origin));
  return [q.dot(v3(it.S.u)), q.dot(v3(it.S.v))];
}
// Offset fields (world sideways and up/down) for an offset in the stub frame
function shiftFields(S, d) {
  const second = Math.abs(S.w[2]) > 0.7 ? [0, -1, 0] : [0, 0, 1];
  const a = [S.u[0], S.v[0]], b = [S.u[0] * second[0] + S.u[1] * second[1] + S.u[2] * second[2], S.v[0] * second[0] + S.v[1] * second[1] + S.v[2] * second[2]];
  const det = a[0] * b[1] - b[0] * a[1]; if (Math.abs(det) < 1e-6) return null;
  return [(d[0] * b[1] - b[0] * d[1]) / det, (a[0] * d[1] - d[0] * a[1]) / det];
}
// Offset in the stub frame for the offset fields (the reverse of shiftFields)
function fieldShift(S, f) {
  const second = Math.abs(S.w[2]) > 0.7 ? [0, -1, 0] : [0, 0, 1];
  const a = [S.u[0], S.v[0]], b = [S.u[0] * second[0] + S.u[1] * second[1] + S.u[2] * second[2], S.v[0] * second[0] + S.v[1] * second[1] + S.v[2] * second[2]];
  return [f[0] * a[0] + f[1] * b[0], f[0] * a[1] + f[1] * b[1]];
}
// Size, turn or offset typed into a field: the shown stub takes it over at once (the exact stub follows). Only
// what differs from the settings the shown stub was worked out for is taken from the fields, so a stub that had to
// be made smaller or could not move as far as asked stays as it was worked out.
export function stubFollowFields() {
  if (!active() || drag.it) return;
  const it = items[0], S = it.S, B = S.place, P = it.P, Rq = S.rect || {}, num = (id) => Number($(id).value) || 0;
  const w = num('cutRectW'), h = num('cutRectH'), rot = num('cutRectRot');
  const sized = w > 0 && h > 0 && (Math.abs(w - (Rq.w || 0)) > 1e-6 || Math.abs(h - (Rq.h || 0)) > 1e-6);
  P.w = sized ? Math.max(1, Math.min(200, w)) : B.w; P.h = sized ? Math.max(1, Math.min(200, h)) : B.h;
  P.rot = Math.abs(rot - (Rq.rot || 0)) > 1e-6 ? rot : B.rot;
  const d = fieldShift(S, [num('cutShiftS'), num('cutShiftV')]), q = S.shift || [0, 0];
  // (the fields may also show where a limited offset really took the stub, rounded to 0.1 mm)
  const asked = B.t0 && Math.hypot(d[0] - q[0], d[1] - q[1]) > 1e-6 && Math.hypot(B.t0[0] + d[0] - B.c[0], B.t0[1] + d[1] - B.c[1]) > 0.08;
  P.c = asked ? [B.t0[0] + d[0], B.t0[1] + d[1]] : [...B.c];
  const moved = P.w !== B.w || P.h !== B.h || P.rot !== B.rot || P.c[0] !== B.c[0] || P.c[1] !== B.c[1];
  if (moved) followDrag(it);
  else { for (const o of it.objs) { o.matrixAutoUpdate = true; o.matrix.identity(); o.updateMatrix(); } requestRender(); }
  redraw();
}
// A handle is being dragged (a result that comes back meanwhile waits until it is let go)
export const stubDragging = () => !!drag.it;
export function whenStubDragEnds(fn) { if (drag.it) afterDrag = fn; else fn(); }
const r05 = (x) => Math.round(x * 2) / 2, r01 = (x) => Math.round(x * 10) / 10;
function commit(it, k) {
  const P = it.P;
  if (k === 'move') {
    // the offset of the place where it was let go, from the thickest spot: not added to the old field values,
    // which may ask for more than the stub could follow (an offset that was limited)
    const f = it.P.t0 ? shiftFields(it.S, [P.c[0] - P.t0[0], P.c[1] - P.t0[1]]) : null; if (!f) return;
    $('cutShiftS').value = String(Math.max(-100, Math.min(100, r01(f[0]))));
    $('cutShiftV').value = String(Math.max(-100, Math.min(100, r01(f[1]))));
    $('cutShiftS').onchange();
    return;
  }
  // a size handle fixes both sizes, so the other one no longer follows the automatic size
  $('cutRectW').value = String(Math.max(1, Math.min(200, r05(P.w))));
  $('cutRectH').value = String(Math.max(1, Math.min(200, r05(P.h))));
  let rot = Math.round(P.rot); rot = ((rot + 180) % 360 + 360) % 360 - 180;
  $('cutRectRot').value = String(rot);
  $('cutRectW').onchange();
}
// Test helper: size the shown stub has now, size it was worked out for, and whether it is shown moved or stretched
export function stubFollowState() {
  const it = items[0]; if (!it) return null;
  return { w: +it.P.w.toFixed(2), h: +it.P.h.toFixed(2), rot: +it.P.rot.toFixed(1), baseW: +it.S.place.w.toFixed(2), baseH: +it.S.place.h.toFixed(2), follows: it.objs.some((o) => !o.matrixAutoUpdate) };
}
// Test helper: screen positions of the handles
export function stubHandleScreens() {
  if (!active()) return [];
  const r = canvas.getBoundingClientRect();
  return items.flatMap((it) => handles(it).map((h) => ({ kind: h.kind, x: r.left + h.s.x, y: r.top + h.s.y })));
}
// Wire up event handlers; called once from app.js
export function setupStubHandles() {
  const el = renderer.domElement;
  canvas = document.createElement('canvas'); canvas.id = 'stubHandles';
  canvas.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none;z-index:2';
  el.parentElement.appendChild(canvas); ctx = canvas.getContext('2d');
  new ResizeObserver(() => redraw()).observe(el.parentElement);
  controls.addEventListener('change', () => { if (items.length) redraw(); });
  $('cutStubFine').addEventListener('toggle', () => redraw());
  $('cutShape').addEventListener('change', () => redraw());
  // On the window in the capture phase: a handle wins over the handlers of every tool (a path point would be set)
  window.addEventListener('pointerdown', (e) => {
    if (e.target !== el || e.button !== 0) return;
    const h = handleAt(e); if (!h) return;
    const p = planePoint(e, h.it); if (!p) return;
    const P = h.it.P;
    Object.assign(drag, { it: h.it, kind: h.kind, p0: p, c0: [...P.c], w0: P.w, h0: P.h, rot0: P.rot, a0: Math.atan2(p[1] - P.c[1], p[0] - P.c[0]) });
    controls.enabled = false; setDownAt(null); el.setPointerCapture(e.pointerId); e.stopImmediatePropagation(); redraw();
  }, true);
  el.addEventListener('pointermove', (e) => {
    if (!drag.it) {
      const h = handleAt(e), same = h && hover && h.it === hover.it && h.kind === hover.kind && h.h === hover.h;
      if (!same && (h || hover)) { hover = h; el.style.cursor = h ? (h.kind === 'move' ? 'move' : 'grab') : ''; redraw(); }
      return;
    }
    e.stopImmediatePropagation();
    const p = planePoint(e, drag.it); if (!p) return;
    const P = drag.it.P, d = [p[0] - P.c[0], p[1] - P.c[1]], { e: ax, f } = axes(P);
    if (drag.kind === 'move') P.c = [drag.c0[0] + p[0] - drag.p0[0], drag.c0[1] + p[1] - drag.p0[1]];
    else if (drag.kind === 'w') P.w = Math.max(1, 2 * Math.abs(d[0] * ax[0] + d[1] * ax[1]));
    else if (drag.kind === 'h') P.h = Math.max(1, 2 * Math.abs(d[0] * f[0] + d[1] * f[1]));
    else if (drag.kind === 'rot') P.rot = drag.rot0 + ((Math.atan2(d[1], d[0]) - drag.a0) * 180) / Math.PI;
    followDrag(drag.it); el.style.cursor = 'grabbing'; redraw();
  }, true);
  const end = () => {
    if (!drag.it) return;
    const moved = drag.it.P.w !== drag.w0 || drag.it.P.h !== drag.h0 || drag.it.P.rot !== drag.rot0 || drag.it.P.c[0] !== drag.c0[0] || drag.it.P.c[1] !== drag.c0[1];
    // a result that came back during the drag is shown only if the drag changed nothing (else it is out of date
    // and the drag asks for a new one)
    const later = afterDrag, it = drag.it, kind = drag.kind; afterDrag = null;
    drag.it = null; controls.enabled = true; el.style.cursor = ''; redraw();
    if (moved) commit(it, kind); else if (later) later();
  };
  el.addEventListener('pointerup', end, true); el.addEventListener('pointercancel', end, true);
}
