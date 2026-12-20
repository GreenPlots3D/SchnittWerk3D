// Colour tool: palette, painting selections and whole parts
import * as THREE from 'three';
import { $, reportError, state, status, lassoLike } from './context.js';
import { cancelRegionJob, clearRegion, recomputeRegion, reg, setKeepRegion, topoOf } from './region-tool.js';
import { gcParts, pushEdit, snapCut, trimHistory, updateUndoButtons } from './history.js';
import { hiArrays, meshArrays } from './mesh.js';
import { regionJobBase } from './cut.js';
import { rebuildMeshes } from './view.js';
import { renderPartList } from './parts.js';
import { updatePlanePreview } from './cut-plane.js';
import { brushCursor } from './brush.js';
import { refreshAll, setMode, setTool, TOOLS, updateHint } from './modes.js';
import { lassoReset, lassoUpdateSegs } from './lasso.js';
import { renderRegionPanel } from './region-preview.js';
import { workerCall } from './workers.js';
import { tl, tln, tlNum } from '../i18n.js';

// Colour faces for multi-material printing (AMS). Selection works with magic wand, brush or lasso as for
// cutting, but the colour tool keeps its own selection, selection tool and slider values (see setPaintActive).
// Per part: p.paint = Uint8Array per triangle of the export mesh (original, otherwise working mesh), 0 = base
// colour (filament 1), k = palette colour k (filament k+1). Colours follow along through cuts and connectors.
// Up to 16 filaments, the number Bambu Studio manages (four AMS units); the default colours are chosen to stay
// clearly distinguishable from each other
export const MAX_PALETTE = 16;
const DEFAULT_PALETTE = ['#8d96a3', '#222222', '#f4f4f4', '#d33a2c', '#2f6fdb', '#f2c230', '#2e9d58', '#8a4fc7',
  '#ef7d1a', '#e45a9b', '#1fb5c4', '#7a4b2a', '#9bcf3a', '#1f3a7a', '#d9c39a', '#8c1d3b'];
export function savePalette() { try { localStorage.setItem('schnittwerk.palette', JSON.stringify(state.palette)); } catch (e) { /* irrelevant */ } }
export function exportArrays(p) { return hiArrays(p) || meshArrays(p.m); }
export function renderPalette() {
  const box = $('paletteList'); if (!box) return;
  box.textContent = '';
  state.palette.forEach((c, i) => {
    const b = document.createElement('div'); b.className = 'pal' + (i === state.paintSlot ? ' sel' : '');
    const sw = document.createElement('button'); sw.className = 'palsw'; sw.style.background = c; sw.title = i ? tl('Filament {k} wählen; ausgewählte Flächen werden sofort damit eingefärbt', { k: i + 1 }) : tl('Filament 1 ist die Grundfarbe. Damit einfärben entfernt Farbe.');
    // With faces selected, a click on a filament colours them right away
    sw.onclick = () => { state.paintSlot = i; renderPalette(); renderPartList(); if (hasPaintSelection()) paintSelection(); };
    const lab = document.createElement('span'); lab.className = 'palname'; lab.textContent = i ? `Filament ${i + 1}` : state.palette.length > 8 ? tl('Grundfarbe') : 'Filament 1 · ' + tl('Grundfarbe');
    const pick = document.createElement('input'); pick.type = 'color'; pick.value = c; pick.title = tl('Farbe ändern (nur Anzeige, das Filament wählst du im Slicer)');
    pick.oninput = () => { state.palette[i] = pick.value; sw.style.background = pick.value; savePalette(); refreshPaintColors(); };
    // Picking a colour for a filament while faces are selected also colours them with it
    pick.onchange = () => { if (!hasPaintSelection()) return; state.paintSlot = i; renderPalette(); renderPartList(); paintSelection(); };
    b.append(sw, lab, pick); box.append(b);
  });
  // Buttons that cannot act stay clickable but dimmed, so a click can say why (a disabled button shows no reason)
  const full = state.palette.length >= MAX_PALETTE, inUse = lastSlotUsers();
  $('palAdd').classList.toggle('off', full); $('palAdd').title = full ? tl('Höchstens {n} Filamente', { n: MAX_PALETTE }) : tl('Weiteres Filament anlegen');
  $('palDel').disabled = state.palette.length <= 2; $('palDel').classList.toggle('off', inUse.length > 0);
  $('palDel').title = inUse.length ? tl('Filament {k} ist noch eingefärbt ({names}). Erst diese Flächen umfärben.', { k: state.palette.length, names: nameList(inUse) }) : tl('Filament {k} entfernen', { k: state.palette.length });
  const many = state.palette.length > 8; box.classList.toggle('many', many); box.style.gridTemplateRows = many ? `repeat(${Math.ceil(state.palette.length / 2)}, auto)` : '';
  $('paintApply').textContent = state.paintSlot ? tl('Auswahl mit Filament {k} einfärben', { k: state.paintSlot + 1 }) : tl('Farbe in der Auswahl entfernen');
  const sp = state.parts[state.selected];
  if ($('paintPart')) $('paintPart').textContent = state.paintSlot ? tl('{name} komplett mit Filament {k} einfärben', { name: sp ? sp.name : tl('Teil'), k: state.paintSlot + 1 }) : tl('Farbe von {name} komplett entfernen', { name: sp ? sp.name : tl('Teil') });
}
// Names of the parts that still use the last palette colour (it can only be removed when unused)
function lastSlotUsers() { const k = state.palette.length - 1; return state.parts.filter((p) => p.paint && p.paint.some((v) => v >= k)).map((p) => p.name); }
const nameList = (n) => n.length > 3 ? `${n.slice(0, 3).join(', ')} ${tl('und {n} weitere', { n: n.length - 3 })}` : n.join(', ');
function refreshPaintColors() { state.parts.forEach((p) => { if (p.mesh) for (const ch of p.mesh.children) if (ch.userData.paintSlot) ch.material.color.set(state.palette[ch.userData.paintSlot] || '#ff00ff'); }); }
// Show coloured triangles as separate meshes above the part (they share the part's vertices and cost hardly any
// memory)
export function addPaintOverlay(p) {
  if (!p.paint || !p.mesh) return;
  const g = p.mesh.geometry, I = g.index ? g.index.array : null;
  if ((I ? I.length / 3 : g.getAttribute('position').count / 3) !== p.paint.length) { console.warn('Farben passen nicht zum Netz, nicht angezeigt'); return; }
  const lists = new Map();
  for (let t = 0; t < p.paint.length; t++) { const v = p.paint[t]; if (!v) continue; let l = lists.get(v); if (!l) { l = []; lists.set(v, l); } if (I) l.push(I[t * 3], I[t * 3 + 1], I[t * 3 + 2]); else l.push(t * 3, t * 3 + 1, t * 3 + 2); }
  for (const [v, l] of lists) {
    const og = new THREE.BufferGeometry(); og.setAttribute('position', g.getAttribute('position')); if (g.getAttribute('normal')) og.setAttribute('normal', g.getAttribute('normal'));
    og.setIndex(new THREE.BufferAttribute(l.length > 65535 * 3 ? new Uint32Array(l) : new Uint32Array(l), 1));
    const m = new THREE.Mesh(og, new THREE.MeshStandardMaterial({ color: state.palette[v] || '#ff00ff', roughness: 0.55, metalness: 0.05, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 }));
    m.userData.paintSlot = v; m.raycast = () => {}; p.mesh.add(m);
  }
}
function hasPaintSelection() { return !!(reg.paint && !reg.bucket && state.mode === 'region' && reg.lab && reg.lab.some((v) => v)); }
async function paintSelection() {
  const idx = reg.partIdx, p = state.parts[idx];
  if (reg.pending) { status(tl('Die Auswahl wird noch berechnet, gleich noch einmal drücken.'), 'info'); return; }
  if (!p || !reg.lab || state.working) return;
  const T = p.topo, slot = state.paintSlot;
  state.working = true; document.body.classList.add('is-busy', 'working');
  status(p.hi ? tl('Übertrage die Auswahl aufs Original und färbe ein …') : tl('Färbe ein …'), 'busy');
  await new Promise((r) => setTimeout(r, 30));
  try {
    let mask;
    if (p.hi) {
      const hiA = hiArrays(p);
      const r = await workerCall({ job: 'paint', ...regionJobBase(p, T), hi: { pos: hiA.pos, tri: hiA.tri } });
      mask = r.lab;
    } else mask = reg.lab;
    const n = exportArrays(p).tri.length / 3;
    if (mask.length !== n) throw new Error(tl('Interner Fehler beim Einfärben (Netzgröße passt nicht).'));
    const paint = p.paint ? Uint8Array.from(p.paint) : new Uint8Array(n);
    let cnt = 0; for (let f = 0; f < n; f++) if (mask[f]) { paint[f] = slot; cnt++; }
    if (!cnt) { status(tl('Im Original wurde nichts ausgewählt. Bitte die Auswahl etwas größer machen.'), 'warn'); return; }
    state.history.push(snapCut(slot ? tl('Einfärben') : tl('Farbe entfernen'))); state.redo = []; trimHistory();
    const np = { ...p, paint: paint.some((v) => v) ? paint : null, mesh: null, pick: null, _ins: null };
    state.parts[idx] = np;
    const keepIdx = idx; clearRegion(); reg.partIdx = -1; state.selected = keepIdx;
    rebuildMeshes(); refreshAll(); updateUndoButtons(); renderPalette();
    status(slot ? tl('Eingefärbt mit Filament {k} ({n} Dreiecke). Weitere Stellen auswählen oder mit „3MF“ speichern.', { k: slot + 1, n: tlNum(cnt) }) : tl('Farbe entfernt ({n} Dreiecke).', { n: tlNum(cnt) }), 'ok');
  } catch (e) { reportError(e); }
  finally { state.working = false; document.body.classList.remove('is-busy', 'working'); gcParts(); }
}
// Colour a whole part at once: every triangle gets the chosen filament
export function paintWholePart(idx = state.selected, slot = state.paintSlot) {
  const p = state.parts[idx]; if (!p || state.working) return;
  const n = exportArrays(p).tri.length / 3;
  state.history.push(snapCut(slot ? tl('Teil einfärben') : tl('Farbe entfernen'))); state.redo = []; trimHistory();
  const paint = slot ? new Uint8Array(n).fill(slot) : null;
  state.parts[idx] = { ...p, paint, mesh: null, pick: null, _ins: null };
  if (reg.partIdx === idx) clearRegion();
  state.selected = idx;
  rebuildMeshes(); refreshAll(); updateUndoButtons(); renderPalette(); gcParts();
  status(slot ? tl('{name} ist komplett mit Filament {k} eingefärbt. Im 3MF bekommt das ganze Teil dieses Filament.', { name: p.name, k: slot + 1 }) : tl('Farbe von {name} entfernt (Grundfarbe, Filament 1).', { name: p.name }), 'ok');
}
// Toggle in the colour tool: select faces (magic wand, brush, lasso) or whole parts by click (bucket)
export function setBucket(on) {
  reg.bucket = !!on;
  syncPaintTools();
  document.body.classList.toggle('bucket-mode', reg.bucket && reg.paint && state.mode === 'region');
  $('paintAreaBox').hidden = reg.bucket;
  if (reg.paint && state.mode === 'region') { $('toolTitle').textContent = reg.bucket ? tl('Einfärben · Ganze Teile') : `${tl('Einfärben')} · ${TOOLS[reg.tool]?.title || ''}`; $('toolSub').textContent = reg.bucket ? tl('Filament wählen, Teil anklicken') : tl('Fläche auswählen, Filament wählen, einfärben'); }
  if (reg.bucket && (reg.ops.length || reg.lasso.pts.length)) { pushEdit(tl('Eimer')); clearRegion(); updatePlanePreview(); }
  if (reg.bucket && brushCursor) brushCursor.visible = false;
  updateHint();
}

// ---------- Separate selections for cutting and colouring ----------
// The colour tool and the cut tools each keep their own selection, selection tool, brush size and magic wand
// reach. Switching puts the current one aside and brings back the other, as long as its part is unchanged.
const SEL_FIELDS = ['tool', 'seeds', 'ops', 'sel', 'lab', 'plan', 'partIdx', 'capTypes', 'capStub', 'manual', 'lasso', 'pending'];
const SEL_SLIDERS = ['brushSize', 'wandTol'];
const selStash = { cut: null, paint: null };
export function setPaintActive(on) {
  on = !!on;
  if (!!reg.paint === on) return;
  const from = reg.paint ? 'paint' : 'cut', to = on ? 'paint' : 'cut';
  const part = state.parts[reg.partIdx];
  const s = { m: part ? part.m : null, bucket: !!reg.bucket, sliders: {} };
  for (const k of SEL_FIELDS) s[k] = reg[k];
  for (const id of SEL_SLIDERS) s.sliders[id] = $(id).value;
  selStash[from] = s;
  cancelRegionJob();
  const t = selStash[to]; selStash[to] = null;
  reg.paint = on;
  if (!on) reg.bucket = false;
  clearRegion();
  if (t) {
    for (const id of SEL_SLIDERS) { $(id).value = t.sliders[id]; $(id).dispatchEvent(new Event('input')); }
    if (on) reg.bucket = t.bucket;
    reg.tool = t.tool;
    const tp = state.parts[t.partIdx];
    if (tp && t.m && tp.m === t.m && t.partIdx === state.selected) for (const k of SEL_FIELDS) reg[k] = t[k];
    else lassoReset();
  } else if (on) reg.tool = 'wand';
  // Points (automatic suggestions) only exist for cutting
  if (on && reg.tool === 'auto') reg.tool = 'wand';
}
// Show a selection brought back by setPaintActive: compute what was still missing, redraw lasso and preview
export function showRestoredSelection() {
  const part = state.parts[reg.partIdx];
  if (!part || state.mode !== 'region') return;
  if (lassoLike(reg.tool) && reg.lasso.pts.length && !reg.lasso.segs.length) lassoUpdateSegs(topoOf(part));
  const missing = reg.pending || (reg.tool === 'auto' ? reg.seeds.length && !reg.lab : reg.ops.length && !reg.lab);
  if (missing) recomputeRegion();
  else { renderRegionPanel(); updatePlanePreview(); }
}
// Selection tool row in the colour tool: magic wand, brush, lasso or whole parts
export function syncPaintTools() {
  const cur = reg.bucket ? 'part' : reg.tool;
  document.querySelectorAll('[data-ptool]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.ptool === cur)));
}
export function setPaintTool(pt) {
  if (!(reg.paint && state.mode === 'region')) setTool('paint');
  if (pt === 'part') { if (!reg.bucket) setBucket(true); return; }
  if (reg.bucket) setBucket(false);
  if (reg.tool !== pt) {
    // An open (unclosed) lasso is discarded when switching; a closed one stays part of the selection
    if (lassoLike(reg.tool) && reg.lasso.pts.length) { pushEdit(tl('Werkzeugwechsel')); const L = reg.lasso; lassoReset(); if (!L.closed) reg.lasso.op = L.op; }
    reg.tool = pt; setKeepRegion(true); setMode('region'); renderRegionPanel(); updatePlanePreview();
  }
  syncPaintTools();
}

// Wire up event handlers and initial state; called once from app.js
export function setupPaint() {
  state.palette = (() => { try { const v = JSON.parse(localStorage.getItem('schnittwerk.palette') || 'null'); if (Array.isArray(v) && v.length >= 2 && v.length <= MAX_PALETTE && v.every((c) => /^#[0-9a-f]{6}$/i.test(c))) return v; } catch (e) { /* no memory */ } return DEFAULT_PALETTE.slice(0, 4); })();
  state.paintSlot = 1;
  $('paintApply').onclick = paintSelection;
  $('paintPart').onclick = () => paintWholePart();
  document.querySelectorAll('[data-ptool]').forEach((b) => (b.onclick = () => setPaintTool(b.dataset.ptool)));
  $('palAdd').onclick = () => { if (state.palette.length >= MAX_PALETTE) { status(tl('Mehr als {n} Filamente gehen nicht, so viele verwaltet auch Bambu Studio höchstens.', { n: MAX_PALETTE }), 'warn'); return; } state.palette.push(DEFAULT_PALETTE[state.palette.length] || '#888888'); state.paintSlot = state.palette.length - 1; savePalette(); renderPalette(); };
  $('palDel').onclick = () => { if (state.palette.length <= 2) return; const inUse = lastSlotUsers(); if (inUse.length) { status(tln(inUse.length, 'Filament {k} lässt sich nicht entfernen: {names} ist noch damit eingefärbt. Färbe diese Flächen erst mit einem anderen Filament ein (oder mit Filament 1, um die Farbe zu entfernen).', 'Filament {k} lässt sich nicht entfernen: {names} sind noch damit eingefärbt. Färbe diese Flächen erst mit einem anderen Filament ein (oder mit Filament 1, um die Farbe zu entfernen).', { k: state.palette.length, names: nameList(inUse) }), 'warn'); return; } state.palette.pop(); if (state.paintSlot >= state.palette.length) state.paintSlot = state.palette.length - 1; savePalette(); renderPalette(); };
  renderPalette();
}
