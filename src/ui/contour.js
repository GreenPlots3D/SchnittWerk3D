// Contour cut: 2D outline canvas, drawing and editing the cut line
import * as THREE from 'three';
import * as C from '../core.js';
import { $, fmt, reportError, state, status } from './context.js';
import { previewGroup } from './scene.js';
import { geomFromArrays, meshArrays } from './mesh.js';
import { canCut } from './cut.js';
import { contourCamera } from './view.js';
import { cur } from './parts.js';
import { updatePlanePreview } from './cut-plane.js';
import { updateHint } from './modes.js';
import { workerCall } from './workers.js';
import { tl, tln } from '../i18n.js';

const cv = $('draw');
const ctx = cv.getContext('2d');
let outline = null; // {polys, bb}
export let xf = null; // mm -> px
let dragIdx = -1;

// Outline and tool preview are computed in the worker (the part's working mesh is plain arrays here)
let contourIds = 0;
const contourKeyOf = (p) => p.m._contourId || (p.m._contourId = ++contourIds);
async function contourCall(msg) {
  const p = cur(); if (!p) return null;
  const key = contourKeyOf(p);
  let r = await workerCall({ ...msg, key });
  if (r.need) { const a = meshArrays(p.m); r = await workerCall({ ...msg, key, pos: a.pos, tri: a.tri }, [a.pos.buffer, a.tri.buffer]); }
  return r;
}
let outlineReq = 0;
export async function refreshOutline() {
  if (!state.parts.length) return;
  const id = ++outlineReq, part = cur(), view = state.view;
  try {
    const r = await contourCall({ job: 'outline', view });
    if (id !== outlineReq || cur() !== part || state.view !== view || !r) return;
    outline = { polys: r.polys, bb: r.bb };
    drawContour();
  } catch (e) { reportError(e); }
}
let toolReq = 0;
export async function contourToolPreviewAsync(p, pts, closed) {
  const id = ++toolReq, view = state.view;
  try {
    const r = await contourCall({ job: 'contourPreview', view, pts: pts.map((q) => q.slice()), closed });
    // Only the latest request is shown, and only if nothing else replaced the preview meanwhile
    if (id !== toolReq || !r || !r.mesh || state.mode !== 'contour' || cur() !== p) return;
    for (const o of [...previewGroup.children]) if (o.userData.contourTool) { previewGroup.remove(o); o.geometry.dispose(); o.material.dispose(); }
    const g = geomFromArrays(r.mesh);
    const mat = new THREE.MeshBasicMaterial({ color: 0xff5a36, transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthWrite: false });
    const tm = new THREE.Mesh(g, mat); tm.position.copy(p.mesh.position); tm.userData.contourTool = true;
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(g, 30), new THREE.LineBasicMaterial({ color: 0xff5a36 }));
    edges.position.copy(tm.position); edges.userData.contourTool = true;
    previewGroup.add(tm, edges);
  } catch (e) { console.warn(e); }
}
function cssVar(n) { return getComputedStyle(document.documentElement).getPropertyValue(n).trim(); }
export let contourExtHit = false;
// Does the extension a-b run through the model somewhere else? It may leave the silhouette once when it starts
// inside; any further crossing means it cuts through another region. Points on the silhouette count as outside.
function segCrossesOutline(a, b, polys) {
  const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1;
  let n0 = 0;
  for (const poly of polys) for (let i = 0, n = poly.length; i < n; i++) {
    const p = poly[i], q = poly[(i + 1) % n], ex = q[0] - p[0], ey = q[1] - p[1];
    const den = dx * ey - dy * ex; if (Math.abs(den) < 1e-12) continue;
    const t = ((p[0] - a[0]) * ey - (p[1] - a[1]) * ex) / den, u = ((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / den;
    if (t * L > 0.5 && t <= 1 && u >= 0 && u <= 1) n0++;
  }
  let inside = false;
  for (const poly of polys) for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const p = poly[i], q = poly[j];
    if ((p[1] > a[1]) !== (q[1] > a[1]) && a[0] < ((q[0] - p[0]) * (a[1] - p[1])) / (q[1] - p[1]) + p[0]) inside = !inside;
  }
  return n0 > (inside ? 1 : 0);
}
function drawContour() {
  if (!outline) return;
  const r = cv.getBoundingClientRect();
  const dpr = Math.min(devicePixelRatio, 2);
  cv.width = Math.max(1, r.width * dpr); cv.height = Math.max(1, r.height * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const bb = outline.bb;
  const pad = 28;
  const sx = (r.width - 2 * pad) / Math.max(bb.size[0], 1), sy = (r.height - 2 * pad) / Math.max(bb.size[1], 1);
  const s = Math.min(sx, sy);
  const ox = r.width / 2 - ((bb.min[0] + bb.max[0]) / 2) * s;
  const oy = r.height / 2 + ((bb.min[1] + bb.max[1]) / 2) * s;
  xf = { s, ox, oy, toPx: (p) => [ox + p[0] * s, oy - p[1] * s], toMm: (x, y) => [(x - ox) / s, (oy - y) / s] };
  ctx.clearRect(0, 0, r.width, r.height);
  // 10 mm grid
  const step = s * 10 < 8 ? 50 : 10;
  ctx.strokeStyle = cssVar('--grid'); ctx.lineWidth = 1;
  ctx.beginPath();
  const [mx0, my1] = xf.toMm(0, 0), [mx1, my0] = xf.toMm(r.width, r.height);
  for (let x = Math.ceil(mx0 / step) * step; x < mx1; x += step) { const px = xf.toPx([x, 0])[0]; ctx.moveTo(px, 0); ctx.lineTo(px, r.height); }
  for (let y = Math.ceil(my0 / step) * step; y < my1; y += step) { const py = xf.toPx([0, y])[1]; ctx.moveTo(0, py); ctx.lineTo(r.width, py); }
  ctx.stroke();
  // Silhouette
  ctx.beginPath();
  for (const poly of outline.polys) poly.forEach((p, i) => { const q = xf.toPx(p); i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]); });
  ctx.closePath();
  ctx.fillStyle = cssVar('--silhouette'); ctx.fill('evenodd');
  ctx.strokeStyle = cssVar('--fg-soft'); ctx.lineWidth = 1.2; ctx.stroke();
  // Scale bar
  ctx.fillStyle = cssVar('--fg-soft'); ctx.font = '11px ' + cssVar('--font-mono');
  ctx.fillText(tl('Raster {step} mm · {w} × {h} mm', { step, w: fmt(bb.size[0], 0), h: fmt(bb.size[1], 0) }), 8, r.height - 8);
  // Contour
  const pts = state.pts;
  const closed = $('closed').checked;
  contourExtHit = false;
  if (pts.length >= 2 && !closed) {
    // Dashed extension: an open line is extended at both ends and cuts through everything it meets. Where the
    // extension crosses the silhouette it is drawn thicker and the hint says so.
    const ext = (a, b) => { const d = [a[0] - b[0], a[1] - b[1]], l = Math.hypot(...d) || 1; return [a[0] + (d[0] / l) * 2000, a[1] + (d[1] / l) * 2000]; };
    const ends = [[pts[0], ext(pts[0], pts[1])], [pts.at(-1), ext(pts.at(-1), pts.at(-2))]];
    for (const [a, b] of ends) {
      const hit = segCrossesOutline(a, b, outline.polys);
      contourExtHit = contourExtHit || hit;
      ctx.setLineDash(hit ? [7, 4] : [5, 5]); ctx.strokeStyle = cssVar('--cut'); ctx.lineWidth = hit ? 2 : 1.2; ctx.beginPath();
      const q = xf.toPx(a), e = xf.toPx(b); ctx.moveTo(q[0], q[1]); ctx.lineTo(e[0], e[1]); ctx.stroke();
    }
    ctx.setLineDash([]);
  }
  if (pts.length) {
    ctx.strokeStyle = cssVar('--cut'); ctx.lineWidth = 2.2; ctx.beginPath();
    pts.forEach((p, i) => { const q = xf.toPx(p); i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]); });
    if (closed && pts.length > 2) ctx.closePath();
    ctx.stroke();
    pts.forEach((p, i) => {
      const q = xf.toPx(p);
      const closeHere = i === 0 && pts.length >= 3 && !closed;
      ctx.beginPath(); ctx.arc(q[0], q[1], i === dragIdx || closeHere ? 7 : 5, 0, Math.PI * 2);
      ctx.fillStyle = closeHere ? cssVar('--cut') : cssVar('--bg'); ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = cssVar('--cut'); ctx.stroke();
    });
  }
  $('ptCount').textContent = tln(pts.length, '1 Punkt', '{n} Punkte');
}
function nearestPt(x, y) {
  let best = -1, bd = 12;
  state.pts.forEach((p, i) => { const q = xf.toPx(p); const d = Math.hypot(q[0] - x, q[1] - y); if (d < bd) { bd = d; best = i; } });
  return best;
}
function snap(mm) {
  const g = Number($('snap').value);
  return g > 0 ? mm.map((v) => Math.round(v / g) * g) : mm;
}
let prevTimer = 0;
export function contourChanged() {
  drawContour(); if (state.mode === 'contour') updateHint();
  clearTimeout(prevTimer);
  prevTimer = setTimeout(updatePlanePreview, 60);
  $('cutBtn').disabled = !canCut();
}

// Wire up event handlers and initial state; called once from app.js
export function setupContour() {
  new ResizeObserver(() => drawContour()).observe(cv);
  cv.addEventListener('contextmenu', (e) => e.preventDefault());
  cv.addEventListener('pointerdown', (e) => {
    if (!xf) return;
    const r = cv.getBoundingClientRect(); const x = e.clientX - r.left, y = e.clientY - r.top;
    const i = nearestPt(x, y);
    if (e.button === 2) { if (i >= 0) { state.pts.splice(i, 1); contourChanged(); } return; }
    if (i === 0 && state.pts.length >= 3 && !$('closed').checked) {
      $('closed').checked = true; contourChanged();
      status(tl('Kontur geschlossen: Der umfahrene Bereich wird als eigenes Teil herausgelöst. Punkte lassen sich weiter ziehen.'), 'ok');
      return;
    }
    if (i >= 0) { dragIdx = i; cv.setPointerCapture(e.pointerId); drawContour(); return; }
    // Insert point: if close to a segment, insert it there, otherwise append
    const mm = snap(xf.toMm(x, y));
    let ins = state.pts.length;
    for (let k = 0; k < state.pts.length - 1; k++) {
      const a = xf.toPx(state.pts[k]), b = xf.toPx(state.pts[k + 1]);
      const t = Math.max(0, Math.min(1, ((x - a[0]) * (b[0] - a[0]) + (y - a[1]) * (b[1] - a[1])) / ((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2 || 1)));
      if (Math.hypot(a[0] + t * (b[0] - a[0]) - x, a[1] + t * (b[1] - a[1]) - y) < 6) { ins = k + 1; break; }
    }
    state.pts.splice(ins, 0, mm);
    dragIdx = ins; cv.setPointerCapture(e.pointerId);
    contourChanged();
  });
  cv.addEventListener('pointermove', (e) => {
    if (dragIdx < 0) return;
    const r = cv.getBoundingClientRect();
    state.pts[dragIdx] = snap(xf.toMm(e.clientX - r.left, e.clientY - r.top));
    drawContour();
  });
  cv.addEventListener('pointerup', () => { if (dragIdx >= 0) { dragIdx = -1; contourChanged(); } });
  $('clearPts').onclick = () => { state.pts = []; contourChanged(); };
  $('popPt').onclick = () => { state.pts.pop(); contourChanged(); };
  $('closed').onchange = contourChanged;
  $('view').onchange = () => { state.view = $('view').value; state.pts = []; refreshOutline(); contourChanged(); contourCamera(); };
  $('makeDovetail').onclick = () => {
    const kind = $('dtKind') ? $('dtKind').value : 'dovetail', name = { dovetail: tl('Schwalbenschwanz-Profil'), puzzle: tl('Puzzle-Profil'), tongue: tl('Feder-und-Nut-Profil') }[kind];
    if (state.pts.length !== 2) { status(tl('Für das {name} zuerst genau zwei Punkte setzen (Anfang und Ende einer geraden Linie quer durchs Modell).', { name }), 'error'); return; }
    const n = Number($('dtTeeth').value), d = Number($('dtDepth').value);
    state.pts = kind === 'puzzle' ? C.puzzleProfile(state.pts[0], state.pts[1], n, d) : C.dovetailProfile(state.pts[0], state.pts[1], n, d, kind === 'tongue' ? 0 : 0.22);
    $('closed').checked = false;
    contourChanged();
    status(tl('{name} erzeugt. Punkte lassen sich weiter verschieben. Tipp: Fuge auf 0,2–0,3 mm stellen, Dübel sind hier meist unnötig.', { name }), 'ok');
  };
}
