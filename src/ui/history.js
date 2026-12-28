// Undo and redo: edit snapshots, cut entries and cleanup of unused geometry
import { $, state, status, W, lassoLike } from './context.js';
import { cancelRegionJob, keepRegion, lineOpts, recomputeRegion, reg, setKeepRegion, syncCutKind, topoOf } from './region-tool.js';
import { jointRestore, jointSnapshot } from './joint-tool.js';
import { assignConnParams, CONN_TYPES, connParams, connState, effectiveConn, saveConnFields, setConnState, setShownConn, showConnFields, shownConn, updateConnBox } from './connectors.js';
import { applyExplode, explodeCache, rebuildMeshes } from './view.js';
import { renderPartList } from './parts.js';
import { updatePlanePreview } from './cut-plane.js';
import { clearSuggestions } from './suggest.js';
import { lassoUpdateSegs, syncLassoOpButtons } from './lasso.js';
import { renderRegionPanel } from './region-preview.js';
import { refreshAll, setMode, updateHint } from './modes.js';
import { renderPalette, setBucket, setPaintActive } from './paint.js';
import { tl } from '../i18n.js';
import { recutEnd } from './recut.js';

export let restoring = false; // true while an undo step is being restored
const HIST_MAX = 150;
export const CONN_FIELDS = ['connMode', 'connWall', 'plugTol', 'insDepth', 'insAngle', 'insTol', 'cutFace'];
export function connSnapshot() {
  saveConnFields();
  const f = {}; for (const id of CONN_FIELDS) f[id] = $(id).value;
  return { f, params: JSON.parse(JSON.stringify(connParams)) };
}
export function snapEdit(label) {
  return {
    kind: 'edit', label, mode: state.mode, tool: reg.tool, paint: !!reg.paint, partIdx: reg.partIdx,
    ops: reg.ops.slice(), seeds: reg.seeds.map((s) => ({ ...s })), capTypes: reg.capTypes.slice(),
    lasso: { pts: reg.lasso.pts.map((q) => ({ ...q })), closed: reg.lasso.closed, flip: reg.lasso.flip, op: reg.lasso.op, opRef: reg.lasso.opRef, src: reg.lasso.src },
    wandPath: reg.wandPath || null,
    conn: connState || connSnapshot(),
    manual: JSON.parse(JSON.stringify(reg.manual)), planePins: state.planePins ? JSON.parse(JSON.stringify(state.planePins)) : null,
    joint: jointSnapshot(), names: state.parts.map((p) => p.name), dirModes: state.parts.map((p) => p.dirMode || 0),
  };
}
// Manual offsets are not part of ordinary undo steps (moving a part is not a step). Only "back to place" steps carry
// them, so Ctrl+Z can bring a hand-made arrangement back.
export const offsSnapshot = () => state.parts.map((p) => [p.userOff ? p.userOff.slice() : null, p.plateOff ? p.plateOff.slice() : null]);
function restoreOffs(offs) {
  if (!offs || offs.length !== state.parts.length) return;
  offs.forEach(([u, pl], i) => { state.parts[i].userOff = u ? u.slice() : null; state.parts[i].plateOff = pl ? pl.slice() : null; });
  applyExplode(); updatePlanePreview(); renderPartList();
}
const counterSnap = (h) => { if (h.kind === 'cut') return snapCut(h.label); const s = snapEdit(h.label); if (h.offs) s.offs = offsSnapshot(); return s; };
export function trimHistory() { while (state.history.length > HIST_MAX) { const i = state.history.findIndex((h) => h.kind === 'edit'); if (i < 0) break; state.history.splice(i, 1); } }
// Call before a change
export function pushEdit(label) {
  if (restoring) return;
  recutEnd(); // the next editing step fixes an editable cut
  state.history.push(snapEdit(label)); state.redo = []; trimHistory(); updateUndoButtons();
}
// Connector fields: a series of changes in quick succession counts as one step
let connBurst = 0;
export function pushConnEdit() { if (!connBurst) pushEdit(tl('Verbinder-Einstellung')); clearTimeout(connBurst); connBurst = setTimeout(() => { connBurst = 0; }, 1200); }
function restoreEdit(s) {
  restoring = true;
  try {
    if (s.dirModes && s.dirModes.length === state.parts.length && s.dirModes.some((m, i) => m !== (state.parts[i].dirMode || 0))) { s.dirModes.forEach((m, i) => { state.parts[i].dirMode = m; }); explodeCache.key = null; applyExplode(); updatePlanePreview(); }
    if (s.names && s.names.length === state.parts.length && s.names.some((n, i) => n !== state.parts[i].name)) { s.names.forEach((n, i) => { state.parts[i].name = n; }); renderPartList(); }
    for (const [id, v] of Object.entries(s.conn.f)) if ($(id)) $(id).value = v;
    syncCutKind();
    for (const k of Object.keys(connParams)) assignConnParams(k, s.conn.params[k]);
    setShownConn(''); const ct = CONN_TYPES.includes(effectiveConn()) ? effectiveConn() : 'dowel'; showConnFields(ct);
    if (s.mode === 'region') {
      // Colouring and cutting keep separate selections: switch to the one the step belongs to first
      const paintChange = !!s.paint !== !!reg.paint;
      if (paintChange) { if (!s.paint && reg.bucket) setBucket(false); setPaintActive(!!s.paint); }
      if (state.mode !== 'region' || reg.tool !== s.tool || paintChange) { reg.tool = s.tool; setKeepRegion(true); setMode('region'); renderRegionPanel(); if (paintChange) { renderPalette(); setBucket(reg.bucket); } }
    } else if (state.mode !== s.mode) setMode(s.mode);
    const part = state.parts[s.partIdx];
    reg.partIdx = part ? s.partIdx : -1;
    reg.ops = s.ops.slice(); reg.seeds = s.seeds.map((x) => ({ ...x })); reg.capTypes = s.capTypes.slice();
    reg.manual = JSON.parse(JSON.stringify(s.manual || [])); state.planePins = s.planePins ? JSON.parse(JSON.stringify(s.planePins)) : null;
    reg.lasso = { pts: s.lasso.pts.map((q) => ({ ...q })), segs: [], closed: s.lasso.closed, flip: s.lasso.flip, op: s.lasso.op || 'add', opRef: s.lasso.opRef ?? -1, src: s.lasso.src };
    reg.wandPath = s.wandPath || null;
    syncLassoOpButtons();
    if (part && s.partIdx !== state.selected) { state.selected = s.partIdx; rebuildMeshes(); renderPartList(); }
    updateConnBox(); setConnState(connSnapshot());
    if (part && lassoLike(s.tool) && reg.lasso.pts.length) lassoUpdateSegs(topoOf(part));
    if (s.mode === 'joint') { jointRestore(s.joint); }
    else if (!part || s.mode !== 'region') { reg.sel = reg.lab = reg.plan = null; renderRegionPanel(); updatePlanePreview(); }
    else if (lassoLike(s.tool) && reg.lasso.pts.length && !reg.ops.length) { reg.sel = reg.lab = reg.plan = null; renderRegionPanel(); updatePlanePreview(); }
    else if (reg.ops.length || reg.seeds.length) { if (!reuseRegion(s.region, part)) recomputeRegion(); }
    else { reg.sel = reg.lab = reg.plan = null; renderRegionPanel(); updatePlanePreview(); }
    restoreOffs(s.offs);
    updateHint();
  } finally { restoring = false; }
}
export function snapCut(label) {
  const edit = snapEdit(label), region = regionResult();
  // only the newest cut keeps its worked-out selection (a large model's plan holds copies of its mesh)
  if (region) { for (const h of state.history) if (h.kind === 'cut' && h.edit.region) delete h.edit.region; edit.region = region; }
  return { kind: 'cut', label, parts: state.parts.slice(), dowels: state.dowels.slice(), selected: state.selected, nextColor: state.nextColor, edit };
}
// The selection worked out for the part about to be cut, kept with the cut step: undoing the cut shows it again at
// once instead of working it out anew (several seconds on a large model)
function regionResult() {
  const part = state.parts[reg.partIdx];
  if (state.mode !== 'region' || !part || !part.topo || !reg.plan || reg.pending || reg.paint) return null;
  return { part, topo: part.topo, sel: reg.sel, lab: reg.lab, plan: reg.plan, wandBase: reg.wandBase || null, key: JSON.stringify(lineOpts()) };
}
function reuseRegion(r, part) {
  if (!r || r.part !== part || part.topo !== r.topo || reg.paint || JSON.stringify(lineOpts()) !== r.key) return false;
  cancelRegionJob();
  reg.sel = r.sel; reg.lab = r.lab; reg.plan = r.plan; reg.wandBase = r.wandBase;
  renderRegionPanel(); updatePlanePreview();
  return true;
}
function applyEntry(h) {
  if (h.kind === 'cut') {
    clearSuggestions();
    state.parts = h.parts; state.dowels = h.dowels; state.selected = h.selected; state.nextColor = h.nextColor;
    rebuildMeshes(); refreshAll();
  }
  restoreEdit(h.kind === 'cut' ? h.edit : h);
}
export function undoStep() {
  if (state.working) return;
  const h = state.history.pop(); if (!h) return;
  recutEnd();
  state.redo.push(counterSnap(h));
  applyEntry(h); updateUndoButtons();
  status(tl('Rückgängig: {what}.', { what: h.label || tl('Schritt') }), 'info');
}
export function redoStep() {
  if (state.working) return;
  const h = state.redo.pop(); if (!h) return;
  recutEnd();
  state.history.push(counterSnap(h));
  applyEntry(h); updateUndoButtons();
  status(tl('Wiederhergestellt: {what}.', { what: h.label || tl('Schritt') }), 'info');
}
// Release memory of the geometry library: parts that are neither displayed nor in the history (undo/redo) are
// deleted, so memory does not run full after many cuts or several loaded models. The history keeps at most
// HIST_CUTS cuts.
const HIST_CUTS = 25;
const knownMans = new Set(), gcStats = { deleted: 0, err: 0, live: 0 };
export function gcParts() {
  let cuts = state.history.filter((h) => h.kind === 'cut').length;
  while (cuts > HIST_CUTS) { const i = state.history.findIndex((h) => h.kind === 'cut'); state.history.splice(i, 1); cuts--; }
  const live = new Set();
  const addParts = (parts, dowels) => { for (const p of parts || []) { if (p.m) live.add(p.m); if (p.hi && p.hi.man) live.add(p.hi.man); } for (const d of dowels || []) if (d.m) live.add(d.m); };
  addParts(state.parts, state.dowels);
  for (const h of [...state.history, ...state.redo]) if (h.kind === 'cut') addParts(h.parts, h.dowels);
  let del = 0, err = 0;
  for (const m of knownMans) if (!live.has(m)) { try { m.delete(); del++; } catch { err++; } knownMans.delete(m); }
  gcStats.deleted += del; gcStats.err += err; gcStats.live = live.size;
  for (const m of live) knownMans.add(m);
}
export function updateUndoButtons() {
  if (!state.working) gcParts();
  $('undo').disabled = !state.history.length; $('redo').disabled = !state.redo.length;
  const u = state.history[state.history.length - 1], r = state.redo[state.redo.length - 1];
  $('undo').title = u ? tl('Rückgängig: {what} (Strg+Z)', { what: u.label }) : tl('Rückgängig (Strg+Z)');
  $('redo').title = r ? tl('Wiederholen: {what} (Strg+Y)', { what: r.label }) : tl('Wiederholen (Strg+Y)');
}

// Wire up event handlers and initial state; called once from app.js
export function setupHistory() {
  // Every editing step (magic wand click, brush stroke, lasso point, connector setting, cut) is a separate step.
  // Ctrl+Z undoes exactly one, Ctrl+Y or Ctrl+Shift+Z redoes it.
  state.redo = [];
  window.__gcStats = gcStats;
  window.__wasmMB = () => (W && W.HEAPU8 ? Math.round(W.HEAPU8.length / 1048576) : 0);
  $('undo').onclick = undoStep;
  $('redo').onclick = redoStep;
}
