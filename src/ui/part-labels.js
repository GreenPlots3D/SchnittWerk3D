// Part labels: names of the parts in columns left and right of the model, like the callouts of an exploded drawing,
// switched on and off in the explode bar. Each label shows the colour swatch and the name from the parts list and is
// tied to a dot on its part by a thin line. Labels keep the height of their part where there is room and are pushed
// just far enough not to touch their neighbours; lines are kept from crossing. When a column is full, the remaining
// parts keep only their dot, and pointing at the dot shows the name. A click on a label or dot selects the part and
// brings it into view in the parts list.
// Drawn on a transparent canvas over the 3D view in screen pixels, laid out again when the view or the parts change.
import * as THREE from 'three';
import { $, state } from './context.js';
import { camera, controls, renderer } from './scene.js';
import { selectPart } from './parts.js';
import { handPick, handSel } from './hand-tool.js';
import { setDownAt } from './pointer.js';

const KEY = 'schnittwerk.partLabels';
const H = 20, PAD = 7, SW = 8, DOT = 3.5, GAP = 4, HIT_DOT = 8, MARGIN = 28, EDGE = 6; // pixels
let on = false, canvas = null, ctx = null, dirty = false, hover = -1, fontCss = '';
const placed = []; // per drawn part: index, anchor, label box (null: dot only), side, colour, name
const v = new THREE.Vector3(), box = new THREE.Box3(), size = new THREE.Vector3();
const widths = new Map();

export const partLabelsOn = () => on;

// Point on the part's surface near its middle, in the part's own coordinates (cached per mesh)
function anchorLocal(p) {
  const P = p.m && p.m.pos; if (!P || !P.length) return null;
  if (p._label && p._label.n === P.length) return p._label.v;
  const step = Math.max(3, Math.floor(P.length / 3 / 20000) * 3);
  let n = 0, cx = 0, cy = 0, cz = 0;
  for (let i = 0; i < P.length; i += step) { cx += P[i]; cy += P[i + 1]; cz += P[i + 2]; n++; }
  cx /= n; cy /= n; cz /= n;
  let best = Infinity, bi = 0;
  for (let i = 0; i < P.length; i += step) { const d = (P[i] - cx) ** 2 + (P[i + 1] - cy) ** 2 + (P[i + 2] - cz) ** 2; if (d < best) { best = d; bi = i; } }
  p._label = { n: P.length, v: new THREE.Vector3(P[bi], P[bi + 1], P[bi + 2]) };
  return p._label.v;
}
function textWidth(s) {
  let w = widths.get(s);
  if (w === undefined) { ctx.font = fontCss; w = Math.ceil(ctx.measureText(s).width); widths.set(s, w); }
  return w;
}
const labelWidth = (name) => PAD + SW + 6 + textWidth(name) + PAD;
const isSel = (i) => (state.picked && i === state.selected) || (state.mode === 'hand' && handSel.has(i));
const hexColor = (c) => '#' + c.toString(16).padStart(6, '0');

// Screen rectangle of a world box (its 8 corners projected)
function screenBox(b, W, Hh) {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let k = 0; k < 8; k++) {
    v.set(k & 1 ? b.max.x : b.min.x, k & 2 ? b.max.y : b.min.y, k & 4 ? b.max.z : b.min.z).project(camera);
    const x = (v.x + 1) / 2 * W, y = (1 - v.y) / 2 * Hh;
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return { x0, x1, y0, y1 };
}
// Do the segments a-b and c-d cross?
function crosses(ax, ay, bx, by, cx, cy, dx, dy) {
  const o = (px, py, qx, qy, rx, ry) => Math.sign((qx - px) * (ry - py) - (qy - py) * (rx - px));
  return o(ax, ay, bx, by, cx, cy) * o(ax, ay, bx, by, dx, dy) < 0 && o(cx, cy, dx, dy, ax, ay) * o(cx, cy, dx, dy, bx, by) < 0;
}

// Lay out all labels for the current view
function layout() {
  placed.length = 0;
  if (!on || !canvas || state.parts.length < 2) return;
  const r = canvas.getBoundingClientRect(), W = r.width, Hh = r.height;
  const items = [];
  let x0 = Infinity, x1 = -Infinity;
  state.parts.forEach((p, i) => {
    if (p.hidden || !p.mesh || !p.mesh.visible) return;
    const a = anchorLocal(p); if (!a) return;
    p.mesh.updateMatrixWorld(true);
    v.copy(a).applyMatrix4(p.mesh.matrixWorld).project(camera);
    if (v.z > 1 || v.z < -1) return; // behind the camera
    const x = (v.x + 1) / 2 * W, y = (1 - v.y) / 2 * Hh;
    if (x < 0 || y < 0 || x > W || y > Hh) return;
    box.setFromObject(p.mesh); box.getSize(size);
    const sb = screenBox(box, W, Hh);
    x0 = Math.min(x0, sb.x0); x1 = Math.max(x1, sb.x1);
    items.push({ i, p, x, y, w: labelWidth(p.name), big: size.x * size.y * size.z });
  });
  if (!items.length) return;
  const mid = (x0 + x1) / 2, slots = Math.max(1, Math.floor((Hh - 2 * EDGE + GAP) / (H + GAP)));
  for (const side of [-1, 1]) {
    let list = items.filter((t) => (side < 0 ? t.x < mid : t.x >= mid));
    if (!list.length) continue;
    // A full column keeps the selected and the larger parts; the others show only their dot
    if (list.length > slots) {
      const keep = new Set([...list].sort((a, b) => (isSel(b.i) - isSel(a.i)) || b.big - a.big).slice(0, slots));
      for (const t of list) if (!keep.has(t)) placed.push({ i: t.i, x: t.x, y: t.y, b: null, side, col: hexColor(t.p.color), name: t.p.name });
      list = list.filter((t) => keep.has(t));
    }
    list.sort((a, b) => a.y - b.y);
    const n = list.length, ys = list.map((t) => t.y - H / 2);
    // Push down where labels would touch, then back up from the bottom edge, then keep inside the top edge
    for (let k = 0; k < n; k++) ys[k] = Math.max(ys[k], k ? ys[k - 1] + H + GAP : EDGE);
    for (let k = n - 1; k >= 0; k--) ys[k] = Math.min(ys[k], k === n - 1 ? Hh - EDGE - H : ys[k + 1] - H - GAP);
    for (let k = 0; k < n; k++) ys[k] = Math.max(ys[k], k ? ys[k - 1] + H + GAP : EDGE);
    const wmax = Math.max(...list.map((t) => t.w));
    // Column edge next to the model: labels right-aligned left of it, left-aligned right of it, kept on screen
    const edge = side < 0 ? Math.max(EDGE + wmax, x0 - MARGIN) : Math.min(W - EDGE - wmax, x1 + MARGIN);
    // Labels keep their slots; swap the parts of two slots while their lines cross
    for (let pass = 0; pass < n; pass++) {
      let swapped = false;
      for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) {
        const A = list[a], B = list[b];
        if (crosses(A.x, A.y, edge, ys[a] + H / 2, B.x, B.y, edge, ys[b] + H / 2)) { list[a] = B; list[b] = A; swapped = true; }
      }
      if (!swapped) break;
    }
    list.forEach((t, k) => {
      const bx = side < 0 ? edge - t.w : edge;
      placed.push({ i: t.i, x: t.x, y: t.y, b: { x: Math.round(bx), y: Math.round(ys[k]), w: t.w, h: H }, side, col: hexColor(t.p.color), name: t.p.name });
    });
  }
}

export function partLabelsSync() { if (!canvas || (!on && !placed.length)) return; if (dirty) return; dirty = true; requestAnimationFrame(draw); }

const css = (k, d) => getComputedStyle(document.documentElement).getPropertyValue(k).trim() || d;
function roundRect(x, y, w, h, rr) { ctx.beginPath(); ctx.moveTo(x + rr, y); ctx.arcTo(x + w, y, x + w, y + h, rr); ctx.arcTo(x + w, y + h, x, y + h, rr); ctx.arcTo(x, y + h, x, y, rr); ctx.arcTo(x, y, x + w, y, rr); ctx.closePath(); }
function drawLabel(b, s, sel, hv, c) {
  const { x, y, w, h } = b;
  ctx.globalAlpha = 0.92; ctx.fillStyle = c.panel; roundRect(x, y, w, h, 5); ctx.fill(); ctx.globalAlpha = 1;
  ctx.strokeStyle = sel ? c.acc : hv ? c.fg : c.line; ctx.lineWidth = sel ? 1.5 : 1; roundRect(x + 0.5, y + 0.5, w - 1, h - 1, 5); ctx.stroke();
  ctx.fillStyle = s.col; roundRect(x + PAD, y + (h - SW) / 2, SW, SW, 2); ctx.fill();
  ctx.fillStyle = c.fg; ctx.fillText(s.name, x + PAD + SW + 6, y + h / 2 + 0.5);
}
function draw() {
  dirty = false; if (!canvas) return;
  const r = canvas.getBoundingClientRect(), dpr = Math.min(devicePixelRatio || 1, 3);
  if (canvas.width !== Math.round(r.width * dpr) || canvas.height !== Math.round(r.height * dpr)) { canvas.width = Math.round(r.width * dpr); canvas.height = Math.round(r.height * dpr); }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, r.width, r.height);
  layout();
  if (!placed.length) return;
  const c = { acc: css('--accent', '#5aa2ff'), panel: css('--panel', '#171b21'), fg: css('--fg', '#e9edf2'), line: css('--line-strong', '#3a424e') };
  ctx.font = fontCss; ctx.textBaseline = 'middle'; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  // Lines first (selected last, on top), so that no line runs over a label
  const order = [...placed].sort((a, b) => isSel(a.i) - isSel(b.i));
  for (const s of order) {
    if (!s.b) continue;
    const sel = isSel(s.i), ex = s.side < 0 ? s.b.x + s.b.w : s.b.x, ey = s.b.y + s.b.h / 2, kx = ex - s.side * 10;
    ctx.strokeStyle = sel ? c.acc : c.fg; ctx.globalAlpha = sel || s.i === hover ? 1 : 0.5; ctx.lineWidth = sel ? 1.3 : 1;
    ctx.beginPath(); ctx.moveTo(s.x, s.y); ctx.lineTo(kx, ey); ctx.lineTo(ex, ey); ctx.stroke(); ctx.globalAlpha = 1;
  }
  let tip = null;
  for (const s of order) {
    const sel = isSel(s.i), hv = s.i === hover;
    ctx.fillStyle = s.col; ctx.strokeStyle = sel ? c.acc : c.panel; ctx.lineWidth = sel || hv ? 2 : 1.4;
    ctx.beginPath(); ctx.arc(s.x, s.y, s.b ? DOT : DOT + 1, 0, 7); ctx.fill(); ctx.stroke();
    if (s.b) drawLabel(s.b, s, sel, hv, c); else if (hv) tip = s;
  }
  // A part without a label shows its name next to the dot while pointed at
  if (tip) { const w = labelWidth(tip.name); drawLabel({ x: Math.min(r.width - EDGE - w, tip.x + 10), y: Math.max(EDGE, tip.y - H - 6), w, h: H }, tip, isSel(tip.i), true, c); }
}

// Part under the pointer: label box first, then dot
function labelAt(e) {
  const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
  for (const s of placed) if (s.b && x >= s.b.x && x <= s.b.x + s.b.w && y >= s.b.y && y <= s.b.y + s.b.h) return s.i;
  let best = -1, bd = HIT_DOT;
  for (const s of placed) { const d = Math.hypot(x - s.x, y - s.y); if (d < bd) { bd = d; best = s.i; } }
  return best;
}
function pick(i, add) {
  if (state.mode === 'hand') handPick(i, add); else if (i !== state.selected || !state.picked) selectPart(i);
  const li = $('parts') && $('parts').children[i];
  if (li) { li.scrollIntoView({ block: 'nearest' }); li.classList.add('flash'); setTimeout(() => li.classList.remove('flash'), 900); }
  partLabelsSync();
}
export function setPartLabels(val) {
  on = !!val;
  try { localStorage.setItem(KEY, on ? '1' : '0'); } catch { /* storage unavailable */ }
  const b = $('partLabels'); if (b) b.setAttribute('aria-pressed', on ? 'true' : 'false');
  if (!on) { hover = -1; if (renderer.domElement.style.cursor === 'pointer') renderer.domElement.style.cursor = ''; }
  if (canvas) { dirty = false; draw(); }
}
// Test helper: drawn labels with their part index, side, anchor and screen box (null: dot only)
export function partLabelScreens() {
  const r = canvas.getBoundingClientRect();
  return placed.map((s) => ({ i: s.i, name: s.name, side: s.side, x: r.left + s.x, y: r.top + s.y, box: s.b ? { x: r.left + s.b.x, y: r.top + s.b.y, w: s.b.w, h: s.b.h } : null }));
}
// Test helper: time of one layout in ms
export function partLabelLayoutTime() { const t = performance.now(); layout(); return performance.now() - t; }

// Wire up event handlers; called once from app.js (after setupPullArrows, so that a handle wins over a label)
export function setupPartLabels() {
  const el = renderer.domElement;
  canvas = document.createElement('canvas'); canvas.id = 'partLabelsLayer';
  canvas.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none;z-index:1';
  el.parentElement.appendChild(canvas); ctx = canvas.getContext('2d');
  fontCss = `500 11.5px ${getComputedStyle(document.body).fontFamily || 'sans-serif'}`;
  new ResizeObserver(() => partLabelsSync()).observe(el.parentElement);
  controls.addEventListener('change', () => partLabelsSync());
  $('partLabels').onclick = () => setPartLabels(!on);
  let saved = false; try { saved = localStorage.getItem(KEY) === '1'; } catch { /* storage unavailable */ }
  setPartLabels(saved);
  window.addEventListener('pointerdown', (e) => {
    if (!on || e.target !== el || e.button !== 0 || state.working || !placed.length) return;
    const i = labelAt(e); if (i < 0) return;
    controls.enabled = false; setDownAt(null); e.stopImmediatePropagation(); e.preventDefault();
    pick(i, e.shiftKey);
    const up = () => { controls.enabled = true; window.removeEventListener('pointerup', up, true); };
    window.addEventListener('pointerup', up, true);
  }, true);
  el.addEventListener('pointermove', (e) => {
    if (!on || e.buttons) return;
    const i = labelAt(e);
    if (i !== hover) { hover = i; el.style.cursor = i >= 0 ? 'pointer' : ''; partLabelsSync(); }
  });
  el.addEventListener('pointerleave', () => { if (hover >= 0) { hover = -1; el.style.cursor = ''; partLabelsSync(); } });
}
