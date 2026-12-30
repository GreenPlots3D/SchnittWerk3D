// Part list: naming, selection, build-volume fit check and the list in the right panel
import * as C from '../core.js';
import { hullXY, plateYaw } from '../chop.js';
import { $, fmt, PART_COLORS, state, status, W } from './context.js';
import { clearRegion } from './region-tool.js';
import { recutEnd } from './recut.js';
import { joint, jointEnter, jointSeamStatus } from './joint-tool.js';
import { gcParts, pushEdit, snapCut, trimHistory, updateUndoButtons } from './history.js';
import { hiToArrays, meshArrays, partTriCount, toMeshPart, volArea } from './mesh.js';
import { matDensity } from './materials.js';
import { paintWholePart } from './paint.js';
import { handPick, handSel, resetPlaces } from './hand-tool.js';
import { xfApply, xfAttach, xfDetach, xfm, xfPending } from './transform.js';
import { applyExplode, explodeCache, explodeMax, frameCamera, rebuildMeshes, setExplodeCache, syncPlaceButtons } from './view.js';
import { exportFiles, exportParts } from './export.js';
import { updatePlanePreview } from './cut-plane.js';
import { clearSuggestions } from './suggest.js';
import { refreshAll } from './modes.js';
import { tl, tln, tlNum } from '../i18n.js';
import { partLabelsSync } from './part-labels.js';

export let partNo = 0;
export let seamNo = 0; // last assigned seam number (engraving)
export const newName = () => tl('Teil {n}', { n: ++partNo });
export function setModel(m, name, hi = null) { setModelParts([{ m, hi }], name); }
export function setModelParts(list, name) {
  recutEnd(); // an editable cut belongs to the model that is being replaced
  clearSuggestions(); clearRegion();
  partNo = list.length; seamNo = 0; handSel.clear();
  // a new model: the connector tool must not keep the part numbers of the previous one
  joint.a = -1; joint.b = -1; joint.cap = null; joint.pins = []; joint.sel = -1;
  state.parts = list.map((x, i) => ({ m: toMeshPart(x.m), hi: hiToArrays(x.hi), name: x.name || tl('Teil {n}', { n: i + 1 }), color: x.color ?? PART_COLORS[i % PART_COLORS.length], mesh: null, fromImport: true, paint: x.paint || null }));
  state.nextColor = list.length; state.dowels = []; state.selected = 0; state.picked = false; state.history = []; state.redo = []; state.pts = [];
  const bs = state.parts.map((p) => C.bbox(p.m));
  const mn = [0, 1, 2].map((k) => Math.min(...bs.map((x) => x.min[k]))), mx = [0, 1, 2].map((k) => Math.max(...bs.map((x) => x.max[k])));
  const b = { min: mn, max: mx, size: [0, 1, 2].map((k) => mx[k] - mn[k]) };
  state.modelCenter = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
  state.modelDiag = Math.hypot(...b.size); setExplodeCache({ key: '', dirs: null });
  $('explode').max = explodeMax(); $('explode').value = 0;
  rebuildMeshes(); frameCamera(); refreshAll(); gcParts();
  const tri = state.parts.reduce((s, p) => s + partTriCount(p), 0), anyHi = state.parts.some((p) => p.hi);
  const vol = state.parts.reduce((s, p) => s + p.m.volume(), 0), loTri = state.parts.reduce((s, p) => s + p.m.numTri(), 0);
  $('targetH').value = Math.round(b.size[2]);
  $('modelInfo').textContent = `${name}: ${fmt(b.size[0])} × ${fmt(b.size[1])} × ${fmt(b.size[2])} mm · ${list.length > 1 ? tl('{n} Teile', { n: list.length }) + ' · ' : ''}${tl('{n} Dreiecke', { n: tlNum(tri) })}${anyHi ? ' ' + tl('(Original)') : ''} · ${fmt(vol / 1000)} cm³`;
  $('modelInfo').title = anyHi ? tl('Angezeigt, geschnitten und gespeichert wird das Original. Zum Auswählen rechnet das Programm mit {n} Dreiecken.', { n: tlNum(loTri) }) : '';
}

export function selectPart(i) {
  if (i !== state.selected) { clearSuggestions(); clearRegion(); }
  state.selected = Math.max(0, Math.min(i, state.parts.length - 1));
  state.pts = [];
  rebuildMeshes(); refreshAll();
  if (state.mode === 'joint') { joint.done = ''; joint.k = 0; jointEnter(state.selected); jointSeamStatus(); }
  // Rotate tool: the gizmo follows; a pending rotation of the previous part is applied
  if (state.mode === 'xform' && xfm.idx !== state.selected) {
    if (xfm.idx >= 0 && xfPending()) { const i0 = xfm.idx, q = xfm.q.clone(), t = xfm.t.clone(), tgt = state.selected; xfDetach(); xfApply(i0, q, t, tgt); }
    else xfAttach(state.selected);
  }
}

export function cur() { return state.parts[state.selected]; }

// 'fits' as it is, 'yaw' when turned flat on the plate (done automatically in the plate view and the 3MF),
// 'rotated' only when laid on its side, 'no' otherwise
export function buildFits(size, p = null) {
  const bv = [Number($('bvx').value), Number($('bvy').value), Number($('bvz').value)];
  const s = [...size].sort((a, b) => b - a), v = [...bv].sort((a, b) => b - a);
  if (size[0] <= bv[0] && size[1] <= bv[1] && size[2] <= bv[2]) return 'fits';
  if (p && size[2] <= bv[2] && partYaw(p).fits) return 'yaw';
  if (s.every((x, i) => x <= v[i])) return 'rotated';
  return 'no';
}
// Turn about z that makes the part's footprint fit the bed (0 when it fits as it is). Cached per part and bed.
export function partYaw(p) {
  const bed = [Number($('bvx').value), Number($('bvy').value)];
  const key = bed.join(',') + '|' + p.m.numTri() + '|' + (p.center || []).join(',');
  if (p._yaw && p._yaw.key === key) return p._yaw;
  if (!p._hull || p._hull.n !== p.m.numTri()) p._hull = { n: p.m.numTri(), h: hullXY(p.m.pos) };
  const b = C.bbox(p.m);
  const r = b.size[0] <= bed[0] && b.size[1] <= bed[1] ? { yaw: 0, fits: true } : plateYaw(p._hull.h, bed);
  p._yaw = { key, yaw: r.fits ? r.yaw : 0, fits: r.fits };
  return p._yaw;
}
// Bounding box of a part turned by yaw about the origin (vertices from the working mesh)
export function yawBox(p, yaw) {
  const c = Math.cos(yaw), sn = Math.sin(yaw), h = p._hull.h, b = C.bbox(p.m);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < h.length; i += 2) { const x = h[i] * c - h[i + 1] * sn, y = h[i] * sn + h[i + 1] * c; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return { min: [x0, y0, b.min[2]], max: [x1, y1, b.max[2]], size: [x1 - x0, y1 - y0, b.size[2]] };
}

// Rough filament estimate per part, as a slicer would print it with common settings: outer shell (two walls of
// 0.42 mm, about the same on top and bottom) plus 15 % infill inside, no supports, no brim. Print time from an
// average volumetric flow of 10 mm³/s including travel. Good for comparing parts, the slicer is exact.
const EST = { shell: 0.85, infill: 0.15, flow: 10, filR: 0.875 };
const vaCache = new WeakMap();
export function partEstimate(p) {
  const a = (p.hi && p.hi.mesh) || (p.m.pos ? p.m : null);
  let va = a && vaCache.get(a);
  if (!va) { va = volArea(a || meshArrays(p.m)); if (a) vaCache.set(a, va); }
  const v = Math.max(0, va.v), shell = Math.min(v, va.a * EST.shell), used = shell + EST.infill * (v - shell);
  const { name, density } = matDensity();
  return { vol: v, used, grams: (used / 1000) * density, meters: used / (Math.PI * EST.filR * EST.filR) / 1000, hours: used / EST.flow / 3600, mat: name };
}
const fmtG = (g) => (g >= 1000 ? `${fmt(g / 1000, g >= 10000 ? 1 : 2)} kg` : `${fmt(g, g < 10 ? 1 : 0)} g`);
const fmtH = (h) => (h < 1 ? `${Math.max(1, Math.round(h * 60))} min` : `${fmt(Math.floor(h), 0)} h ${String(Math.round((h % 1) * 60)).padStart(2, '0')} min`);
// Short form for the parts list: "26 min", "1 h 05"
const fmtHShort = (h) => { const m = Math.max(1, Math.round(h * 60)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`; };
function estTitle(e) { return tl('Schätzung für {mat}: etwa {g}, {m} m Filament (1,75 mm), Druckzeit etwa {h}. Volumen {v} cm³. Angenommen: 2 Wände, 15 % Füllung, ohne Stützen und Rand; der Slicer rechnet genauer.', { mat: e.mat, g: fmtG(e.grams), m: fmt(e.meters, 1), h: fmtH(e.hours), v: fmt(e.vol / 1000, 1) }); }

export function renderPartList() {
  const ul = $('parts');
  ul.textContent = '';
  const tot = { g: 0, h: 0, m: 0 }; let mat = '';
  state.parts.forEach((p, i) => {
    const b = C.bbox(p.m);
    const li = document.createElement('li');
    li.className = 'part' + ((state.picked && i === state.selected) || (state.mode === 'hand' && handSel.has(i)) ? ' sel' : '');
    const sw = document.createElement('span'); sw.className = 'sw'; sw.style.background = '#' + p.color.toString(16).padStart(6, '0');
    const est = partEstimate(p); tot.g += est.grams; tot.h += est.hours; tot.m += est.meters;
    const nm = document.createElement('button'); nm.className = 'pname'; { const t = document.createElement('span'); t.className = 'pn'; t.textContent = p.name; nm.append(t); } nm.title = tl('{name}: auswählen, Doppelklick zum Umbenennen', { name: p.name }); nm.onclick = (e) => {
      // Detect a double click via the click count: the first click rebuilds the list, so a dblclick event would
      // never arrive
      if (e.detail < 2) { if (state.mode === 'hand') handPick(i, e.shiftKey); else if (i !== state.selected || !state.picked) selectPart(i); return; }
      const nm = li.querySelector('.pname'); if (!nm) return;
      const inp = document.createElement('input'); inp.className = 'rename'; inp.value = p.name; nm.replaceWith(inp); li.classList.add('renaming'); inp.focus(); inp.select();
      let fin = false; const done = (ok) => { if (fin) return; fin = true; const v = inp.value.trim().slice(0, 40); if (ok && v && v !== p.name) { pushEdit(tl('Umbenennen')); p.name = v; } renderPartList(); };
      inp.onkeydown = (ev) => { if (ev.key === 'Enter') done(true); else if (ev.key === 'Escape') done(false); ev.stopPropagation(); };
      inp.onblur = () => done(true);
    };
    if (p.hidden) li.classList.add('hidden-part');
    const eye = document.createElement('button'); eye.className = 'eye'; eye.title = p.hidden ? tl('Teil einblenden') : tl('Teil ausblenden');
    eye.innerHTML = `<svg><use href="#i-${p.hidden ? 'eye-off' : 'eye'}"/></svg>`;
    eye.onclick = (e) => { e.stopPropagation(); p.hidden = !p.hidden; if (p.hidden && state.parts.filter((x) => !x.hidden).length === 0) p.hidden = false; applyExplode(); updatePlanePreview(); renderPartList(); };
    const dims = document.createElement('span'); dims.className = 'dims'; dims.textContent = `${fmt(b.size[0], 0)}×${fmt(b.size[1], 0)}×${fmt(b.size[2], 0)}`;
    const fit = buildFits(b.size, p);
    const chip = document.createElement('span'); chip.className = 'chip ' + (fit === 'yaw' ? 'fits' : fit);
    chip.textContent = fit === 'fits' ? tl('passt') : fit === 'yaw' ? tl('passt') + ' ↻' : fit === 'rotated' ? tl('gedreht') : tl('zu groß');
    chip.title = fit === 'fits' ? tl('Passt in den Bauraum') : fit === 'yaw' ? tl('Passt, flach auf der Druckplatte um {a}° gedreht. Das machen die Plattenansicht und der 3MF-Export automatisch.', { a: fmt(Math.abs(partYaw(p).yaw) * 180 / Math.PI, 0) }) : fit === 'rotated' ? tl('Passt nur, wenn du es im Slicer auf die Seite legst') : tl('Größer als der Bauraum – weiter schneiden oder automatisch aufteilen');
    const ex = document.createElement('button'); ex.className = 'mini'; ex.textContent = 'STL'; ex.title = tl('Dieses Teil als STL speichern');
    ex.onclick = () => exportParts([{ file: `${state.modelName}_${p.name}.stl`, p }]);
    // In the colour tool: colour a whole part with one click
    const pf = document.createElement('button'); pf.className = 'eye paintpart'; pf.innerHTML = '<svg><use href="#i-paint"/></svg>';
    pf.title = state.paintSlot ? tl('{name} komplett mit Filament {k} einfärben', { name: p.name, k: state.paintSlot + 1 }) : tl('Farbe von {name} entfernen', { name: p.name });
    pf.onclick = (e) => { e.stopPropagation(); paintWholePart(i); };
    // Shown only while the part is moved by hand in the current view (applyExplode keeps it in step)
    const back = document.createElement('button'); back.className = 'eye resetpart'; back.innerHTML = '<svg><use href="#i-undo"/></svg>';
    back.title = tl('{name} zurück an seinen Platz', { name: p.name }); back.dataset.i = String(i); back.hidden = true;
    back.onclick = (e) => { e.stopPropagation(); resetPlaces([i]); };
    const del = document.createElement('button'); del.className = 'eye delpart'; del.innerHTML = '<svg><use href="#i-trash"/></svg>';
    del.title = tl('{name} entfernen (Entf), Strg+Z holt es zurück', { name: p.name }); del.onclick = (e) => { e.stopPropagation(); deletePart(i); };
    // Two lines: the name gets the full width, dimensions, fit badge and buttons go below it
    const meta = document.createElement('span'); meta.className = 'pmeta'; meta.append(dims, chip);
    const wt = document.createElement('span'); wt.className = 'pest'; wt.title = estTitle(est); mat = est.mat;
    for (const txt of [fmtG(est.grams), fmtHShort(est.hours)]) { const x = document.createElement('span'); x.textContent = txt; wt.append(x); }
    nm.append(wt);
    li.append(sw, nm, meta, back, eye, pf, ex, del);
    ul.append(li);
  });
  syncPlaceButtons();
  state.dowels.forEach((d) => {
    const li = document.createElement('li'); li.className = 'part dowel';
    const sw = document.createElement('span'); sw.className = 'sw ring';
    const nm = document.createElement('span'); nm.className = 'pname'; nm.textContent = `${d.count}× ${d.label}`; nm.title = nm.textContent;
    const dims = document.createElement('span'); dims.className = 'dims'; dims.textContent = tl('lose Dübel');
    const ex = document.createElement('button'); ex.className = 'mini'; ex.textContent = 'STL';
    ex.onclick = () => exportFiles([[`${state.modelName}_duebel_${d.label.replace(/[^0-9a-z×x,.]/gi, '')}_x${d.count}.stl`, C.toSTL(dowelRow(d), 'duebel')]]);
    const del = document.createElement('button'); del.className = 'eye delpart'; del.innerHTML = '<svg><use href="#i-trash"/></svg>';
    del.title = tl('Diese Dübel entfernen'); del.onclick = (e) => { e.stopPropagation(); deletePart(state.dowels.indexOf(d), true); };
    const meta = document.createElement('span'); meta.className = 'pmeta'; meta.append(dims);
    li.append(sw, nm, meta, ex, del);
    ul.append(li);
  });
  updateUndoButtons();
  partLabelsSync();
  $('partCount').textContent = tln(state.parts.length, '1 Teil', '{n} Teile');
  $('partCount').title = '';
  const any = state.parts.length > 0;
  $('partSum').hidden = !any; $('sumNote').hidden = !any;
  if (any) {
    $('sumG').textContent = fmtG(tot.g); $('sumMat').textContent = `Filament ${mat}`; $('sumM').textContent = `${fmt(tot.m, tot.m < 10 ? 1 : 0)} m`; $('sumH').textContent = `≈ ${fmtHShort(tot.h)}`;
    $('partSum').title = tl('Alle Teile zusammen, Schätzung für {mat}: etwa {g}, {m} m Filament, Druckzeit etwa {h}.', { mat, g: fmtG(tot.g), m: fmt(tot.m, 1), h: fmtH(tot.h) });
  }
}

export function dowelRow(d) {
  const list = [];
  for (let i = 0; i < d.count; i++) list.push(d.m.translate([i * (d.r * 2 + 4), 0, 0]));
  return W.Manifold.union(list);
}
// Remove a part or loose dowels from the list, with undo.
export function deletePart(i, dowel = false) {
  if (state.working) return;
  const list = dowel ? state.dowels : state.parts, p = list[i]; if (!p) return;
  if (!dowel && state.parts.length === 1) { status(tl('Das letzte Teil lässt sich nicht entfernen. Für etwas Neues einfach ein anderes Modell öffnen.'), 'info'); return; }
  const name = dowel ? tl('{n}× Dübel {label}', { n: p.count, label: p.label }) : p.name;
  state.history.push(snapCut(tl('Entfernen: {name}', { name }))); state.redo = []; trimHistory();
  list.splice(i, 1);
  if (!dowel) {
    if (state.selected >= i && state.selected > 0) state.selected--;
    clearSuggestions(); clearRegion();
    if (state.mode === 'joint') { joint.a = -1; joint.b = -1; joint.cap = null; joint.pins = []; }
    if (state.mode === 'xform') xfDetach();
  }
  rebuildMeshes(); refreshAll(); updateUndoButtons();
  if (!dowel && state.mode === 'joint') jointEnter(state.selected);
  status(tl('{name} entfernt. Strg+Z holt es zurück.', { name }), 'ok');
}
export function setPartNo(v) { partNo = v; return v; }
export function setSeamNo(v) { seamNo = v; return v; }