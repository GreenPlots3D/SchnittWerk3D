// Contour cut: 2D outline canvas, drawing and editing the cut line
import * as THREE from 'three';
import * as C from '../core.js';
import { $, fmt, reportError, state, status } from './context.js';
import { previewGroup, renderer } from './scene.js';
import { geomFromArrays, meshArrays } from './mesh.js';
import { canCut } from './cut.js';
import { contourCamera } from './view.js';
import { cur } from './parts.js';
import { updatePlanePreview } from './cut-plane.js';
import { updateHint } from './modes.js';
import { workerCall } from './workers.js';
import { tl, tln } from '../i18n.js';
import { clearDepthHandles, onDepthCommit, setDepthHandles } from './contour-depth.js';

const cv = $('draw');
const ctx = cv.getContext('2d');
let outline = null; // {polys, bb, view, part}
export let xf = null; // mm -> px
let dragIdx = -1;
// Zoom and pan of the drawing: zoom factor over the fitted view, and the point (mm) at the middle of the canvas
const zv = { zoom: 1, c: null };
const ZOOM_MIN = 0.5, ZOOM_MAX = 60;
let pan = null; // {x, y, c} while panning with the middle or right mouse button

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
    if (!outline || outline.part !== part || outline.view !== view) { zv.zoom = 1; zv.c = null; }
    outline = { polys: r.polys, bb: r.bb, part, view };
    drawContour();
  } catch (e) { reportError(e); }
}
let toolReq = 0;
// Depth limit of a closed contour from the panel: {offset, depth} in mm, or null for a cut through the whole model
function depthOpts() {
  if (!$('closed').checked || !$('depthOn').checked) return null;
  const depth = Math.max(0.5, Number($('depthLen').value) || 0), offset = Math.max(0, Number($('depthOff').value) || 0);
  return { depth, offset };
}
// Slab of the last preview (with the measured front), valid for exactly these points, view and depth settings
let lastLim = null;
const limKey = (p) => JSON.stringify([contourKeyOf(p), state.view, state.pts, depthOpts()]);
// Depth settings for the cut job; carries the front measured by the preview so the cut uses the slab shown
export function contourDepth() {
  const d = depthOpts(); if (!d) return null;
  const p = cur();
  return lastLim && p && lastLim.key === limKey(p) ? { ...d, front: lastLim.lim.front } : d;
}
export let contourDepthEmpty = false;
export async function contourToolPreviewAsync(p, pts, closed) {
  const id = ++toolReq, view = state.view, depth = closed ? depthOpts() : null, key = limKey(p);
  try {
    const r = await contourCall({ job: 'contourPreview', view, pts: pts.map((q) => q.slice()), closed, depth });
    // Only the latest request is shown, and only if nothing else replaced the preview meanwhile
    if (id !== toolReq || !r || state.mode !== 'contour' || cur() !== p) return;
    const wasEmpty = contourDepthEmpty;
    contourDepthEmpty = !!r.empty;
    if (wasEmpty !== contourDepthEmpty) updateHint();
    lastLim = r.lim ? { key, lim: r.lim } : null;
    for (const o of [...previewGroup.children]) if (o.userData.contourTool) { previewGroup.remove(o); o.geometry.dispose(); o.material.dispose(); }
    if (!r.mesh) { clearDepthHandles(); return; }
    const g = geomFromArrays(r.mesh);
    const mat = new THREE.MeshBasicMaterial({ color: 0xff5a36, transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthWrite: false });
    const tm = new THREE.Mesh(g, mat); tm.position.copy(p.mesh.position); tm.userData.contourTool = true;
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(g, 30), new THREE.LineBasicMaterial({ color: 0xff5a36 }));
    edges.position.copy(tm.position); edges.userData.contourTool = true;
    const objs = [tm, edges];
    if (r.lim) {
      // A short tool usually lies inside the model: its hidden part is shown faintly through the model
      const ghost = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0xff5a36, transparent: true, opacity: 0.12, side: THREE.DoubleSide, depthWrite: false, depthTest: false }));
      ghost.position.copy(tm.position); ghost.userData.contourTool = true; ghost.userData.sharedGeometry = true; ghost.renderOrder = 3;
      const hidden = new THREE.LineSegments(edges.geometry, new THREE.LineDashedMaterial({ color: 0xff5a36, dashSize: 0.8, gapSize: 0.6, transparent: true, opacity: 0.75, depthTest: false }));
      hidden.computeLineDistances(); hidden.position.copy(tm.position); hidden.userData.contourTool = true; hidden.userData.sharedGeometry = true; hidden.renderOrder = 3;
      objs.push(ghost, hidden);
    }
    previewGroup.add(...objs);
    if (r.lim) {
      const c = pts.reduce((a, q) => [a[0] + q[0] / pts.length, a[1] + q[1] / pts.length], [0, 0]);
      setDepthHandles({ V: C.VIEWS[view], c, lim: r.lim, off: p.mesh.position.clone(), objs });
    } else clearDepthHandles();
  } catch (e) { console.warn(e); }
}
// Called by the depth handles while dragging: settings in the panel follow, the preview is recomputed on release
export function setDepthFields(offset, depth) {
  $('depthOff').value = String(offset); $('depthLen').value = String(depth);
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
// Shaded model in the drawing: the part's 3D mesh rendered from the drawing direction with an orthographic camera
// into an offscreen target of the main renderer (no second WebGL context, the mesh buffers are shared). The picture
// is kept and only rendered again when the part, view, zoom, size or theme changes, not while points are dragged.
const shade = { scene: null, cam: null, mesh: null, light: null, rt: null, key: '', img: null, buf: null, lut: null };
function shadeSetup() {
  shade.scene = new THREE.Scene();
  shade.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  shade.mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshLambertMaterial({ side: THREE.DoubleSide }));
  shade.hemi = new THREE.HemisphereLight(0xffffff, 0x303844, 1.25);
  shade.light = new THREE.DirectionalLight(0xffffff, 1.7);
  shade.scene.add(shade.mesh, shade.hemi, shade.light, shade.light.target);
  shade.img = document.createElement('canvas');
  // the target holds linear values; this table turns them into the screen's sRGB
  shade.lut = new Uint8ClampedArray(256);
  for (let i = 0; i < 256; i++) { const l = i / 255; shade.lut[i] = Math.round(255 * (l <= 0.0031308 ? 12.92 * l : 1.055 * Math.pow(l, 1 / 2.4) - 0.055)); }
}
function drawShaded(r, dpr) {
  const p = cur(); if (!p || !p.mesh || !outline) return false;
  const V = C.VIEWS[outline.view]; if (!V) return false;
  const W = Math.max(1, Math.round(r.width * dpr)), H = Math.max(1, Math.round(r.height * dpr));
  const key = [p.mesh.geometry.uuid, outline.view, xf.s.toFixed(5), xf.ox.toFixed(2), xf.oy.toFixed(2), W, H, cssVar('--accent'), cssVar('--fg-soft')].join('|');
  if (key !== shade.key) {
    if (!shade.scene) shadeSetup();
    try {
      const bb = outline.bb, u = new THREE.Vector3(...V.u), v = new THREE.Vector3(...V.v), w = new THREE.Vector3(...V.w);
      shade.mesh.geometry = p.mesh.geometry;
      shade.mesh.material.color.set(cssVar('--accent')).lerp(new THREE.Color(cssVar('--fg-soft')), 0.45);
      // camera on the view axis in front of the part (frame origin in u and v), looking along -w with v up
      const cam = shade.cam, [mx0, my1] = xf.toMm(0, 0), [mx1, my0] = xf.toMm(r.width, r.height);
      cam.position.copy(w).multiplyScalar(bb.max[2] + 10); cam.up.copy(v); cam.lookAt(0, 0, 0);
      cam.left = mx0; cam.right = mx1; cam.top = my1; cam.bottom = my0;
      cam.near = 1; cam.far = bb.size[2] + 20; cam.updateProjectionMatrix();
      shade.light.position.copy(w).multiplyScalar(0.8).addScaledVector(v, 0.5).addScaledVector(u, -0.3); shade.light.target.position.set(0, 0, 0);
      if (!shade.rt || shade.rt.width !== W || shade.rt.height !== H) { if (shade.rt) shade.rt.dispose(); shade.rt = new THREE.WebGLRenderTarget(W, H); shade.buf = new Uint8Array(W * H * 4); }
      const prevT = renderer.getRenderTarget(), prevC = renderer.getClearColor(new THREE.Color()), prevA = renderer.getClearAlpha();
      renderer.setRenderTarget(shade.rt); renderer.setClearColor(0x000000, 0); renderer.clear(); renderer.render(shade.scene, cam);
      renderer.readRenderTargetPixels(shade.rt, 0, 0, W, H, shade.buf);
      renderer.setRenderTarget(prevT); renderer.setClearColor(prevC, prevA);
      shade.mesh.geometry = new THREE.BufferGeometry(); // do not keep the part's geometry alive
      // flip rows (the target starts at the bottom) and convert to sRGB
      shade.img.width = W; shade.img.height = H;
      const ic = shade.img.getContext('2d'), id = ic.createImageData(W, H), d = id.data, b = shade.buf, lut = shade.lut;
      for (let y = 0; y < H; y++) {
        let si = (H - 1 - y) * W * 4, di = y * W * 4;
        for (let x = 0; x < W; x++, si += 4, di += 4) { d[di] = lut[b[si]]; d[di + 1] = lut[b[si + 1]]; d[di + 2] = lut[b[si + 2]]; d[di + 3] = b[si + 3]; }
      }
      ic.putImageData(id, 0, 0);
      shade.key = key;
    } catch (e) { console.warn(e); shade.key = ''; return false; }
  }
  ctx.drawImage(shade.img, 0, 0, r.width, r.height);
  return true;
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
  const s = Math.min(sx, sy) * zv.zoom;
  const c = zv.c || [(bb.min[0] + bb.max[0]) / 2, (bb.min[1] + bb.max[1]) / 2];
  const ox = r.width / 2 - c[0] * s;
  const oy = r.height / 2 + c[1] * s;
  const t = { s, ox, oy, toPx: (p) => [t.ox + p[0] * t.s, t.oy - p[1] * t.s], toMm: (x, y) => [(x - t.ox) / t.s, (t.oy - y) / t.s] };
  xf = t;
  ctx.clearRect(0, 0, r.width, r.height);
  const shaded = $('contourShade').checked && drawShaded(r, dpr);
  // Grid: 1, 10 or 50 mm depending on the zoom
  const step = s * 1 >= 9 ? 1 : s * 10 < 8 ? 50 : 10;
  ctx.strokeStyle = cssVar('--grid'); ctx.lineWidth = 1;
  ctx.beginPath();
  const [mx0, my1] = xf.toMm(0, 0), [mx1, my0] = xf.toMm(r.width, r.height);
  for (let x = Math.ceil(mx0 / step) * step; x < mx1; x += step) { const px = xf.toPx([x, 0])[0]; ctx.moveTo(px, 0); ctx.lineTo(px, r.height); }
  for (let y = Math.ceil(my0 / step) * step; y < my1; y += step) { const py = xf.toPx([0, y])[1]; ctx.moveTo(0, py); ctx.lineTo(r.width, py); }
  ctx.stroke();
  // Silhouette: filled when the model is not drawn shaded, always outlined
  ctx.beginPath();
  for (const poly of outline.polys) poly.forEach((p, i) => { const q = xf.toPx(p); i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]); });
  ctx.closePath();
  if (!shaded) { ctx.fillStyle = cssVar('--silhouette'); ctx.fill('evenodd'); }
  ctx.strokeStyle = cssVar('--fg-soft'); ctx.lineWidth = shaded ? 0.8 : 1.2; ctx.stroke();
  $('zoomVal').textContent = Math.round(zv.zoom * 100) + ' %';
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
  return g > 0 ? mm.map((v) => +(Math.round(v / g) * g).toFixed(6)) : mm;
}
let prevTimer = 0;
export function contourChanged() {
  drawContour(); if (state.mode === 'contour') updateHint();
  clearTimeout(prevTimer);
  prevTimer = setTimeout(updatePlanePreview, 60);
  $('cutBtn').disabled = !canCut();
}

// Zoom and pan redraw at most once per frame (the shaded model is rendered again for each new zoom)
let drawQueued = false;
function requestDraw() { if (drawQueued) return; drawQueued = true; requestAnimationFrame(() => { drawQueued = false; drawContour(); }); }
// Zoom by factor f around the canvas point (x, y), which stays under the pointer
function zoomAt(x, y, f) {
  if (!xf) return;
  const r = cv.getBoundingClientRect(), m = xf.toMm(x, y);
  const z = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, zv.zoom * f)), s = (xf.s / zv.zoom) * z;
  zv.zoom = z;
  zv.c = [m[0] - (x - r.width / 2) / s, m[1] + (y - r.height / 2) / s];
  // keep the transform current at once, so a second wheel step before the next frame zooms around the same point
  xf.s = s; xf.ox = r.width / 2 - zv.c[0] * s; xf.oy = r.height / 2 + zv.c[1] * s;
  requestDraw();
}
// The depth limit only applies to closed contours: its fields are disabled otherwise
function depthUi() {
  const closed = $('closed').checked, on = closed && $('depthOn').checked;
  $('depthOn').disabled = !closed;
  $('depthRow').hidden = !on;
  $('depthNote').hidden = closed;
  if (!on) clearDepthHandles();
}

// Wire up event handlers and initial state; called once from app.js
export function setupContour() {
  new ResizeObserver(() => drawContour()).observe(cv);
  cv.addEventListener('contextmenu', (e) => e.preventDefault());
  // Mouse wheel (or pinch on a touchpad) zooms towards the pointer
  cv.addEventListener('wheel', (e) => {
    if (!xf) return;
    e.preventDefault();
    const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    zoomAt(x, y, Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015)));
  }, { passive: false });
  cv.addEventListener('pointerdown', (e) => {
    if (!xf) return;
    const r = cv.getBoundingClientRect(); const x = e.clientX - r.left, y = e.clientY - r.top;
    const i = nearestPt(x, y);
    // Middle button, or right button away from a point: move the drawing
    if (e.button === 1 || (e.button === 2 && i < 0)) {
      e.preventDefault();
      pan = { x: e.clientX, y: e.clientY, c: xf.toMm(r.width / 2, r.height / 2), moved: false };
      cv.setPointerCapture(e.pointerId); cv.style.cursor = 'grabbing';
      return;
    }
    if (e.button === 2) { state.pts.splice(i, 1); contourChanged(); return; }
    if (e.button !== 0) return;
    if (i === 0 && state.pts.length >= 3 && !$('closed').checked) {
      $('closed').checked = true; depthUi(); contourChanged();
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
    if (pan) {
      const dx = e.clientX - pan.x, dy = e.clientY - pan.y;
      if (Math.abs(dx) + Math.abs(dy) > 2) pan.moved = true;
      zv.c = [pan.c[0] - dx / xf.s, pan.c[1] + dy / xf.s];
      requestDraw();
      return;
    }
    if (dragIdx < 0) return;
    const r = cv.getBoundingClientRect();
    state.pts[dragIdx] = snap(xf.toMm(e.clientX - r.left, e.clientY - r.top));
    drawContour();
  });
  const endPan = () => { if (pan) { pan = null; cv.style.cursor = ''; } };
  cv.addEventListener('pointerup', () => { endPan(); if (dragIdx >= 0) { dragIdx = -1; contourChanged(); } });
  cv.addEventListener('pointercancel', endPan);
  cv.addEventListener('auxclick', (e) => e.preventDefault());
  $('zoomIn').onclick = () => { const r = cv.getBoundingClientRect(); zoomAt(r.width / 2, r.height / 2, 1.5); };
  $('zoomOut').onclick = () => { const r = cv.getBoundingClientRect(); zoomAt(r.width / 2, r.height / 2, 1 / 1.5); };
  $('zoomFit').onclick = () => { zv.zoom = 1; zv.c = null; drawContour(); };
  $('contourShade').onchange = () => drawContour();
  for (const id of ['depthOn', 'depthLen', 'depthOff']) $(id).addEventListener('change', () => { depthUi(); contourChanged(); });
  // fine raster steps with the decimal separator of the interface language
  for (const o of $('snap').options) if (Number(o.value) > 0 && Number(o.value) < 1) o.textContent = fmt(Number(o.value), 1);
  depthUi();
  onDepthCommit((offset, depth) => { setDepthFields(offset, depth); contourChanged(); });
  $('clearPts').onclick = () => { state.pts = []; contourChanged(); };
  $('popPt').onclick = () => { state.pts.pop(); contourChanged(); };
  $('closed').onchange = () => { depthUi(); contourChanged(); };
  $('view').onchange = () => { state.view = $('view').value; state.pts = []; zv.zoom = 1; zv.c = null; refreshOutline(); contourChanged(); contourCamera(); };
  $('makeDovetail').onclick = () => {
    const kind = $('dtKind') ? $('dtKind').value : 'dovetail', name = { dovetail: tl('Schwalbenschwanz-Profil'), puzzle: tl('Puzzle-Profil'), tongue: tl('Feder-und-Nut-Profil') }[kind];
    if (state.pts.length !== 2) { status(tl('Für das {name} zuerst genau zwei Punkte setzen (Anfang und Ende einer geraden Linie quer durchs Modell).', { name }), 'error'); return; }
    const n = Number($('dtTeeth').value), d = Number($('dtDepth').value);
    state.pts = kind === 'puzzle' ? C.puzzleProfile(state.pts[0], state.pts[1], n, d) : C.dovetailProfile(state.pts[0], state.pts[1], n, d, kind === 'tongue' ? 0 : 0.22);
    $('closed').checked = false; depthUi();
    contourChanged();
    status(tl('{name} erzeugt. Punkte lassen sich weiter verschieben. Tipp: Fuge auf 0,2–0,3 mm stellen, Dübel sind hier meist unnötig.', { name }), 'ok');
  };
}
