// Region selection: magic wand, background part detection, automatic part suggestions, selection operations
import * as THREE from 'three';
import * as C from '../core.js';
import * as R from '../region.js';
import { $, busy, fmt, reportError, state, status, wasmBin, workerError, lassoLike } from './context.js';
import { defaultCapType } from './connectors.js';
import { pushEdit } from './history.js';
import { meshArrays } from './mesh.js';
import { paintWholePart, renderPalette } from './paint.js';
import { rebuildMeshes } from './view.js';
import { cur, renderPartList } from './parts.js';
import { clearPreview, updatePlanePreview } from './cut-plane.js';
import { lassoClick, lassoReset } from './lasso.js';
import { capOpts, capPrevCache, capPrevKey, pathPreviewNote, prepInsideGrid, renderRegionPanel, topoNormals } from './region-preview.js';
import { setTool } from './modes.js';
import { recutChanged, rc } from './recut.js';
import { stubFollowFields, whenStubDragEnds } from './stub-handles.js';
import { tl, tln } from '../i18n.js';

// Automatic part suggestions, see runAutoParts
export const asug = { partIdx: -1, T: null, owner: null, parts: [], mesh: null, busy: false, follow: 60 };
// ---------- Region selection ----------
export let keepRegion = false;
export const reg = { manual: [], tool: 'wand', seeds: [], ops: [], sel: null, lab: null, plan: null, partIdx: -1, capTypes: [], capStub: [], addMode: 1 };
export function clearRegion() {
  reg.seeds = []; reg.ops = []; reg.sel = null; reg.lab = null; reg.plan = null; reg.partIdx = -1; reg.wandPath = null; reg.capTypes = []; reg.capStub = []; reg.pending = false;
  if (typeof lassoReset === 'function' && reg.lasso) lassoReset();
  reg.manual = [];
  renderRegionPanel();
  if (state.mode === 'region') clearPreview();
}
let topoUid = 0;
export function topoOf(part) { if (!part.topo) { part.topo = R.buildTopo(part.m); part.topo.uid = ++topoUid; } return part.topo; }
// Analyse the surface of the selected part in the worker in advance, as soon as things are idle, so the first
// magic wand click does not have to build the topology.
let topoPrepTimer = 0;
export function prepTopo() {
  clearTimeout(topoPrepTimer);
  topoPrepTimer = setTimeout(() => {
    const part = cur();
    if (!part || part.topo || part._topoPending === part.m || !getRegionWorker() || window.__noTopoPrep) return;
    const m = part.m, key = ++topoUid; part._topoPending = m;
    const a = meshArrays(m);
    regionWorkerCall({ job: 'topo', key, lo: a }, [a.pos.buffer, a.tri.buffer]).then((r) => {
      if (part._topoPending === m) part._topoPending = null;
      regionWorkerKey = key; // the worker now knows this surface
      if (part.topo || part.m !== m) return;
      part.topo = Object.assign(r.topo, { uid: key });
    }).catch(() => { if (part._topoPending === m) part._topoPending = null; });
  }, 200);
}
// Magic wand in the background: compute missing click spots in a dedicated worker and cache them here. The rest
// (snapping, separation lines) then runs as usual, with every earlier click coming from the cache.
export let regionWorker = null, regionWorkerKey = -1, regionWorkerBusy = Promise.resolve();
export function getRegionWorker() {
  if (regionWorker !== null) return regionWorker;
  try {
    const src = document.getElementById('worker-src')?.textContent;
    if (!src) throw new Error(tl('kein Worker-Code'));
    regionWorker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
  } catch (e) { console.warn('Zauberstab-Worker nicht verfügbar', e); regionWorker = false; }
  return regionWorker;
}
// stale: asked just before the job starts; a job that is out of date by then (a newer click, edit or undo step
// asked for another one) is not sent and resolves with { stale: true }, so a series of quick changes does not
// queue up one long computation each
export function regionWorkerCall(msg, transfer = [], onProgress = null, stale = null) {
  const w = getRegionWorker();
  if (!w) return Promise.reject(new Error(tl('kein Worker')));
  const run = () => new Promise((resolve, reject) => {
    if (stale && stale()) { resolve({ type: 'done', stale: true }); return; }
    w.onmessage = ({ data }) => {
      if (data.type === 'done') resolve(data);
      else if (data.type === 'progress') { if (onProgress) onProgress(data.msg); }
      else if (data.type !== 'progress') { if (data.wasm) { w.terminate(); if (regionWorker === w) regionWorker = null; } reject(workerError(data)); }
    };
    w.onerror = (e) => reject(new Error(e.message || tl('Fehler im Zauberstab-Worker')));
    w.postMessage({ ...msg, wasm: wasmBin }, transfer);
  });
  const pr = regionWorkerBusy.then(run, run);
  regionWorkerBusy = pr.catch(() => {});
  return pr;
}
async function ensureWandCache(part, T) {
  T.wandCache = T.wandCache || new Map();
  const fols = [...new Set(reg.ops.filter((o) => o.kind === 'wand' && !wandReady(T, o)).map((o) => opFol(o) / 100))];
  for (const follow of fols) await ensureWandCacheF(part, T, follow);
}
async function ensureWandCacheF(part, T, follow) {
  const faces = [...new Set(reg.ops.filter((o) => o.kind === 'wand' && !wandReady(T, o) && opFol(o) / 100 === follow).flatMap((o) => (o.alt >= 0 ? [o.face, o.alt] : [o.face])))].filter((f) => !T.wandCache.has(f + ':' + follow));
  if (!faces.length || !getRegionWorker()) return;
  try {
    let r = null;
    for (let tries = 0; tries < 2; tries++) {
      const msg = { job: 'wand', key: T.uid, faces, follow }, tr = [];
      if (regionWorkerKey !== T.uid || tries) { const a = meshArrays(part.m); msg.lo = a; tr.push(a.pos.buffer, a.tri.buffer); }
      r = await regionWorkerCall(msg, tr);
      regionWorkerKey = T.uid;
      if (!r.needTopo) break;
    }
    for (const it of r.items || []) {
      while (T.wandCache.size >= 40) T.wandCache.delete(T.wandCache.keys().next().value);
      T.wandCache.set(it.face + ':' + follow, { list: it.list, best: it.best });
    }
  } catch (e) { console.warn('Zauberstab im Hintergrund fehlgeschlagen, rechne hier weiter', e); }
}
export function regionTarget(idx) {
  if (reg.partIdx !== idx) { clearRegion(); if (idx !== state.selected) { state.selected = idx; rebuildMeshes(); renderPartList(); renderPalette(); $('selName').textContent = cur().name; } reg.partIdx = idx; }
}
// Magic wand: no modifier = new selection, Shift = add, Alt/right-click = subtract
export function regionClick(idx, hit, e) {
  // Bucket in the colour tool: a click colours the whole part, Alt/right-click removes the colour
  if (reg.paint && reg.bucket) { paintWholePart(idx, e.altKey || e.button === 2 ? 0 : state.paintSlot); return; }
  if (reg.tool === 'brush') return;
  if (lassoLike(reg.tool)) { lassoClick(idx, hit, e); return; }
  if (reg.tool === 'wand') {
    const op = e.altKey || e.button === 2 ? 'sub' : e.shiftKey || e.ctrlKey ? 'add' : 'new';
    if (op === 'sub' && reg.partIdx !== idx) return;
    pushEdit(op === 'sub' ? tl('Zauberstab abziehen') : op === 'add' ? tl('Zauberstab hinzufügen') : tl('Zauberstab'));
    regionTarget(idx);
    reg.wandPath = null;
    if (op === 'new') reg.ops = [];
    let face = hit.faceIndex, tol = Number($('wandTol').value), alt = -1, guardWait = false;
    // Click on a coloured part suggestion: select exactly this suggestion (magic wand at its start face,
    // tolerance auto)
    const sid = !window.__noSugRedirect && asug.owner && asug.partIdx === idx && op !== 'sub' && asug.mesh && asug.mesh.visible ? asug.owner[face] : 0;
    if (sid && asug.parts[sid - 1]) {
      // Take exactly the suggested part (its triangles); the boundary then snaps into the crease
      const faces = []; for (let f = 0; f < asug.owner.length; f++) if (asug.owner[f] === sid) faces.push(f);
      reg.ops.push({ kind: 'part', faces, op: op === 'new' ? 'add' : op, sid });
      recomputeRegion();
      return;
    }
    if (op !== 'sub' && !window.__noAlt && $('wandGuard').checked) {
      // Part detected by the worker at this spot, used as a cross-check against overflowing
      const ap = partitionReady(state.parts[idx]); const id = ap ? ap.owner[face] : 0;
      if (id && ap.parts[id - 1]) alt = ap.parts[id - 1].seed;
      guardWait = !ap;
    }
    reg.ops.push({ kind: 'wand', face, op, tol, fol: sid ? asug.follow : Number($('follow').value), alt, guardWait });
    recomputeRegion();
    return;
  }
  pushEdit(tl('Punkt'));
  regionTarget(idx);
  const forceExclude = e.button === 2 || e.shiftKey || e.altKey;
  const label = forceExclude ? 0 : reg.addMode;
  // Clicking an existing point removes it
  const part = state.parts[idx];
  const P = hit.point.clone().sub(part.mesh.position);
  const tol = Math.max(1.5, Math.hypot(...C.bbox(part.m).size) / 120);
  const i = reg.seeds.findIndex((s) => Math.hypot(s.p[0] - P.x, s.p[1] - P.y, s.p[2] - P.z) < tol);
  if (i >= 0) reg.seeds.splice(i, 1);
  else reg.seeds.push({ face: hit.faceIndex, label, p: P.toArray() });
  recomputeRegion();
}

// ---------- Detect parts silently in the background ----------
// Dedicated worker, so magic wand clicks do not have to wait. As soon as the magic wand edits a part, it is
// segmented once (like "Suggest parts"). The result serves as a cross-check on click and makes "Suggest parts"
// available instantly.
let autoWorker = null, autoWorkerBusy = Promise.resolve();
function getAutoWorker() {
  if (autoWorker !== null) return autoWorker;
  try { const src = document.getElementById('worker-src')?.textContent; if (!src) throw new Error(tl('kein Worker-Code')); autoWorker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' }))); }
  catch (e) { console.warn('Bauteil-Worker nicht verfügbar', e); autoWorker = false; }
  return autoWorker;
}
function autoWorkerCall(msg, transfer, onProgress) {
  const w = getAutoWorker(); if (!w) return Promise.reject(new Error(tl('kein Worker')));
  const run = () => new Promise((resolve, reject) => {
    w.onmessage = ({ data }) => { if (data.type === 'done') resolve(data); else if (data.type === 'progress') onProgress && onProgress(data.msg); else { if (data.wasm) { w.terminate(); if (autoWorker === w) autoWorker = null; } reject(workerError(data)); } };
    w.onerror = (e) => reject(new Error(e.message || tl('Fehler im Bauteil-Worker')));
    w.postMessage({ ...msg, wasm: wasmBin }, transfer);
  });
  const pr = autoWorkerBusy.then(run, run); autoWorkerBusy = pr.catch(() => {}); return pr;
}
const apData = new WeakMap(); // working-mesh topology -> { follow, owner, parts } or { follow, pending, msg }
// The key is the chosen detail level (1 fine ... 4 very coarse)
const AUTO_TAU = [1.0, 1.3, 2.0, 2.4], AUTO_FINE_NAMES = ['fein', 'mittel', 'grob', 'sehr grob'];
const autoFine = () => Number($('autoFine').value) || 2;
function partitionFor(part, follow = autoFine()) {
  const T = topoOf(part); const d = apData.get(T);
  if (d && d.follow === follow) return d.pending || Promise.resolve(d);
  const ent = { follow, msg: '', onmsg: null };
  const a = meshArrays(part.m);
  const colors = ASUG_COLORS.flatMap((h) => { const c = new THREE.Color(h); return [c.r, c.g, c.b]; });
  ent.pending = autoWorkerCall({ job: 'autoParts', key: T.uid, tau: AUTO_TAU[follow - 1] ?? 1.3, lo: a, colors, lift: part.hi ? 0.08 : 0 }, [a.pos.buffer, a.tri.buffer], (m) => { ent.msg = m; if (ent.onmsg) ent.onmsg(m); })
    .then((r) => { const v = { follow, owner: r.owner, parts: r.parts, ms: r.ms, geo: r.geo || null }; if (apData.get(T) === ent) apData.set(T, v); return v; })
    .catch((e) => { if (apData.get(T) === ent) apData.delete(T); throw e; });
  apData.set(T, ent);
  return ent.pending;
}
function partitionReady(part) { if (!part || !part.topo) return null; const d = apData.get(part.topo); return d && !d.pending && d.follow === autoFine() ? d : null; }
let prefetchTimer = 0;
export function prefetchPartition() {
  clearTimeout(prefetchTimer);
  prefetchTimer = setTimeout(() => {
    const part = cur();
    if (!part || state.mode !== 'region' || reg.tool !== 'wand' || state.working || !getAutoWorker()) return;
    if (!part.topo && part._topoPending === part.m) { prefetchPartition(); return; } // surface is currently being analysed in the worker
    if (part.topo && apData.has(part.topo)) return;
    partitionFor(part).then(() => renderAutoPanel()).catch((e) => console.warn('Bauteile im Hintergrund nicht erkannt', e));
    renderAutoPanel();
  }, 600);
}

// ---------- Automatic part suggestions ----------
// The selected part is split geometrically at its creases (no AI, no text prompt) and the parts found are
// coloured. Clicking a colour selects that part; then it continues like the magic wand (correct, choose cut
// face, cut). Computation runs entirely in the worker.
const ASUG_COLORS = ['#f59e0b', '#a855f7', '#10b981', '#ef4444', '#3b82f6', '#ec4899', '#84cc16', '#14b8a6', '#f97316', '#6366f1', '#eab308', '#06b6d4'];
function clearAutoParts() {
  if (asug.mesh) { asug.mesh.parent?.remove(asug.mesh); asug.mesh.geometry.dispose(); asug.mesh.material.dispose(); }
  asug.partIdx = -1; asug.T = null; asug.owner = null; asug.parts = []; asug.mesh = null;
  renderAutoPanel();
}
export function autoPartsStale() { const p = state.parts[asug.partIdx]; return asug.partIdx >= 0 && (!p || p.topo !== asug.T || !p.mesh || asug.mesh?.parent !== p.mesh); }
function drawAutoParts(part, geo = null) {
  if (geo) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(geo.pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(geo.nrm, 3)); g.setAttribute('color', new THREE.BufferAttribute(geo.col, 3));
    const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.65, transparent: true, opacity: 0.78, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 }));
    m.raycast = () => {}; m.renderOrder = 1; part.mesh.add(m); asug.mesh = m; return;
  }
  const T = asug.T, own = asug.owner;
  let n = 0; for (let f = 0; f < T.nT; f++) if (own[f]) n++;
  // Stay below the magic wand selection (which sits 0.2 edge lengths above the surface), otherwise the colours
  // show through
  const vn = topoNormals(T), lift = part.hi ? T.refLen * 0.08 : 0;
  const pos = new Float32Array(n * 9), col = new Float32Array(n * 9), nrm = new Float32Array(n * 9);
  const cc = ASUG_COLORS.map((h) => new THREE.Color(h));
  let o = 0;
  for (let f = 0; f < T.nT; f++) {
    const id = own[f]; if (!id) continue;
    const c = cc[(id - 1) % cc.length];
    for (let k = 0; k < 3; k++) { const v = T.tri[f * 3 + k]; for (let j = 0; j < 3; j++) { pos[o + j] = T.pos[v * 3 + j] + vn[v * 3 + j] * lift; nrm[o + j] = vn[v * 3 + j]; } col[o] = c.r; col[o + 1] = c.g; col[o + 2] = c.b; o += 3; }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3)); g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.65, transparent: true, opacity: 0.78, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 }));
  m.raycast = () => {}; m.renderOrder = 1;
  part.mesh.add(m); asug.mesh = m;
}
export async function runAutoParts() {
  if (asug.busy || state.working) return;
  const idx = state.selected, part = state.parts[idx]; if (!part) return;
  if (!getRegionWorker()) { status(tl('Teile-Vorschläge brauchen die Hintergrund-Berechnung, die hier nicht verfügbar ist.'), 'error'); return; }
  if (state.mode !== 'region' || reg.tool !== 'wand') setTool('wand');
  asug.busy = true; renderAutoPanel();
  status(tl('Suche Bauteile in {name} (im Hintergrund, das Fenster bleibt bedienbar) …', { name: part.name }), 'busy');
  const t0 = performance.now();
  try {
    const T = topoOf(part), follow = autoFine();
    const pr = partitionFor(part, follow); const ent = apData.get(T); if (ent && ent.pending) { if (ent.msg) status(ent.msg, 'busy'); ent.onmsg = (m) => status(m, 'busy'); }
    const r = await pr;
    if (state.parts[idx] !== part || part.topo !== T) { status(tl('Das Teil hat sich inzwischen geändert, bitte die Vorschläge neu anfordern.'), 'info'); return; }
    clearAutoParts();
    asug.partIdx = idx; asug.T = T; asug.owner = r.owner; asug.parts = r.parts; asug.follow = follow; asug.hidden = false;
    if (!r.parts.length) { status(tl('In {name} habe ich keine Bauteile mit klarer Kehle gefunden. Mit dem Zauberstab direkt auswählen.', { name: part.name }), 'info'); renderAutoPanel(); return; }
    drawAutoParts(part, r.geo);
    renderAutoPanel();
    status(tln(r.parts.length, '1 Bauteil vorgeschlagen ({s} s). Klick auf eine Farbe wählt das Bauteil aus, Umschalt+Klick nimmt weitere dazu. Danach wie gewohnt korrigieren und schneiden.', '{n} Bauteile vorgeschlagen ({s} s). Klick auf eine Farbe wählt das Bauteil aus, Umschalt+Klick nimmt weitere dazu. Danach wie gewohnt korrigieren und schneiden.', { s: fmt((performance.now() - t0) / 1000, 1) }), 'ok');
  } catch (e) { reportError(e); }
  finally { asug.busy = false; renderAutoPanel(); }
}
export function renderAutoPanel() {
  const btn = $('autoPartsBtn'); if (!btn) return;
  if (autoPartsStale()) { const m = asug.mesh; asug.mesh = null; if (m) { m.parent?.remove(m); m.geometry.dispose(); m.material.dispose(); } asug.partIdx = -1; asug.T = null; asug.owner = null; asug.parts = []; }
  btn.disabled = asug.busy || !state.parts.length;
  btn.textContent = asug.busy ? tl('Suche Bauteile …') : asug.parts.length ? tl('Neu vorschlagen') : tl('Teile vorschlagen');
  $('autoPartsHide').hidden = !asug.parts.length;
  $('autoPartsHide').textContent = asug.hidden ? tl('Einblenden') : tl('Ausblenden');
  const p = state.parts[asug.partIdx];
  const cp = cur(), ce = cp && cp.topo ? apData.get(cp.topo) : null;
  $('autoPartsInfo').textContent = asug.parts.length && p ? tl('{n} Vorschläge für {name}. Klick auf eine Farbe wählt das Bauteil aus.', { n: asug.parts.length, name: p.name }) : ce && ce.pending ? tl('Erkenne Bauteile im Hintergrund … Der Zauberstab funktioniert schon, wird danach aber treffsicherer.') : ce && ce.parts ? tl('{n} Bauteile erkannt. Der Zauberstab nutzt sie als Gegenprobe, „Teile vorschlagen“ zeigt sie sofort.', { n: ce.parts.length }) : tl('Findet Bauteile wie Kopf, Arme oder Waffe an den Kehlen, rein geometrisch.');
  if (asug.mesh) asug.mesh.visible = !asug.hidden && state.mode === 'region';
}
// Smooth cut edge (across the triangles) or exactly along the triangle edges
// Types of new separation lines: the chosen default on the main seams; small side lines (a strand of hair touching
// the cut) stay flat, an insert or connector there is almost never wanted
const capSize = (c) => { const P = (c.pf || c).poly2 || []; let r = 0; for (const q of P) r = Math.max(r, Math.hypot(q[0], q[1])); return r; };
export function initCapTypes(caps, prev = reg.capTypes) {
  const mx = Math.max(0, ...caps.map(capSize)), def = defaultCapType();
  // earlier choices are kept only while the lines stay the same in number (a new selection starts afresh)
  const keep = prev.length === caps.length;
  return caps.map((c, i) => (keep && prev[i]) || (def !== 'flat' && capSize(c) < 0.4 * mx ? 'flat' : def));
}
// Cut kind of the selection tools: "line" (face follows the separation line), "plane" (straight face, optional
// stub) or "insert" (piece with a fixed depth, pocket in the rest). Stored in the hidden #cutFace select, so
// projects and undo steps keep it like any other field.
const CUT_KIND_HINTS = {
  line: tl('Die Schnittfläche schmiegt sich an die Trennlinie, bündig mit der Fläche darunter. Gut zum Kleben.'),
  plane: tl('Gerade Schnittfläche unter der Linie. Mit einem Stummel über 0 mm bekommt das ausgewählte Teil einen Stummel zum Stecken, der Rest die passende Aufnahme. Die Naht bleibt auf der Linie.'),
  insert: tl('Das ausgewählte Teil wird als Stück mit fester Tiefe herausgelöst, der Rest bekommt eine passende Tasche. Für Augen, Abzeichen oder Steine in anderer Farbe. Die Passung kommt vom Material.'),
};
// Stub fine settings only matter with a stub; the summary flags values that differ from the defaults
const STUB_DEFAULTS = { cutAngle: '0', cutSize: '100', cutTiltF: '0', cutTiltS: '0', cutShape: 'line', cutShiftS: '0', cutShiftV: '0', cutRectW: '0', cutRectH: '0', cutRectRot: '0' };
function syncStubFine() {
  $('cutStubFine').hidden = !(Number($('cutDepth').value) > 0);
  // round and rectangle stubs are sized in mm (fields and handles): the percentage would be a second size
  const sized = $('cutShape').value === 'rect' || $('cutShape').value === 'round';
  // a percentage from an older project stays visible (and in effect on the automatic size) until mm are set
  if (sized && Number($('cutRectW').value) > 0 && Number($('cutRectH').value) > 0) $('cutSize').value = '100';
  $('cutRectRow').hidden = !sized; $('cutSize').closest('label').hidden = sized && Number($('cutSize').value) === 100;
  const changed = Object.entries(STUB_DEFAULTS).some(([id, v]) => id === 'cutShape' ? $(id).value !== v : Number($(id).value) !== Number(v));
  $('cutStubFineSum').textContent = changed ? tl('Feinheiten (angepasst)') : tl('Feinheiten');
}
export function syncCutKind() {
  // unknown values (e.g. from older projects) fall back to "line"
  if (!CUT_KIND_HINTS[$('cutFace').value]) $('cutFace').value = 'line';
  const k = $('cutFace').value;
  document.querySelectorAll('[data-cutkind]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.cutkind === k)));
  $('cutKindHint').textContent = CUT_KIND_HINTS[k];
  $('cutDepthRow').hidden = k !== 'plane';
  syncStubFine();
  $('insDetails').hidden = k !== 'insert';
}
function setCutKind(k) {
  const was = $('cutFace').value;
  if (k === was) return;
  // An editable cut takes the new kind directly (no selection step of its own)
  if (rc.active) { $('cutFace').value = k; syncCutKind(); recutChanged(); return; }
  pushEdit(tl('Schnittart'));
  $('cutFace').value = k; syncCutKind();
  reg.capTypes = []; reg.capStub = [];
  // "plane" changes the separation plan itself; between "line" and "insert" only the line types change
  if ((k === 'plane' || was === 'plane') && (reg.ops.length || reg.seeds.length)) { $('capList').textContent = ''; recomputeRegion(); } // the old card (stub, warnings) must not stay while the new line plan is worked out
  else if (reg.plan) { reg.capTypes = initCapTypes(reg.plan.caps); renderRegionPanel(); updatePlanePreview(); }
}
// Face settings of the cut kind "plane" (straight face with optional stub)
export function faceOpts() {
  const num = (id, lo, hi) => Math.min(hi, Math.max(lo, Number($(id).value) || 0));
  return $('cutFace').value === 'plane' ? { face: 'plane', depth: num('cutDepth', 0, 60), angle: num('cutAngle', 0, 30), tiltF: num('cutTiltF', -60, 60), tiltS: num('cutTiltS', -60, 60), size: num('cutSize', 10, 100), shape: $('cutShape').value, shiftS: num('cutShiftS', -100, 100), shiftV: num('cutShiftV', -100, 100), rectW: num('cutRectW', 0, 200), rectH: num('cutRectH', 0, 200), rectRot: num('cutRectRot', -180, 180) } : {};
}
export function lineOpts() {
  const face = faceOpts();
  // Lines of the path tool are cut exactly along their straight strokes: no smoothing there and no shift onto a
  // support surface
  const paths = reg.ops.filter((o) => o.kind === 'lasso' && Array.isArray(o.straight)).map((o) => ({ pts: o.pts, nrm: o.straight }));
  const smooth = $('smoothCut').checked ? { smoothLine: 14, maxMove: 1.0, flush: !paths.length } : { smoothLine: 2 };
  // Smooth cut edge: brush strokes are cut along their round edge, not along the triangles they selected
  const brushes = $('smoothCut').checked && !window.__noBrushSnap ? reg.ops.filter((o) => o.kind === 'brush' && o.stamps && o.stamps.length).map((o) => ({ stamps: o.stamps, r: o.r, op: o.op, faces: o.faces })) : [];
  // a part already cut (or opened from a project) is cut within its body: there a cut face running through the
  // selection would lose part of it, so such a cut face starts with a wall into the material (see planRegionCut)
  const p = state.parts[reg.partIdx], wall = !!p && !p.fromImport;
  return { ...smooth, ...face, ...(paths.length ? { paths } : {}), ...(brushes.length ? { brushes } : {}), ...(wall ? { wall } : {}) };
}
let regTimer = 0;
// Store the result of a magic wand click as a triangle list on the click itself, so earlier clicks never have to
// be recomputed (a cache would evict them when there are many clicks). Tolerance and edge following belong to
// the individual click and are fixed when clicking. Later slider settings do not change what is already
// selected.
function opTol(o) { return o.tol ?? Number($('wandTol').value); }
function opFol(o) { return o.fol ?? Number($('follow').value); }
function wandKey(o) { return opTol(o) + '|' + opFol(o); }
function wandFaces(T, o) {
  const key = wandKey(o);
  if (o.wf && o.wfKey === key && o.wfT === T.uid) return o.wf;
  let lab = R.wandSelect(T, o.face, 0.5 + opTol(o) / 6, null, opFol(o) / 100);
  // The magic wand depends on where you click; near a groove it sometimes runs past the part. If the click lies
  // in a part detected in the background and the result is clearly larger than that part (and contains it), the
  // part wins (magic wand from its centre).
  if (o.alt >= 0 && o.alt !== o.face) {
    const X = R.wandSelect(T, o.alt, 0.5 + opTol(o) / 6, null, opFol(o) / 100);
    let a0 = 0, ax = 0, both = 0; for (let f = 0; f < T.nT; f++) { const ar = T.area[f]; if (lab[f]) a0 += ar; if (X[f]) { ax += ar; if (lab[f]) both += ar; } }
    if (ax > 0 && a0 > 1.3 * ax && both > 0.9 * ax) { lab = X; o.redirected = true; }
  }
  let n = 0; for (let f = 0; f < T.nT; f++) n += lab[f];
  const out = new Int32Array(n); n = 0; for (let f = 0; f < T.nT; f++) if (lab[f]) out[n++] = f;
  o.wf = out; o.wfKey = key; o.wfT = T.uid;
  return out;
}
function wandReady(T, o) { return !!(o.wf && o.wfKey === wandKey(o) && o.wfT === T.uid); }
export function applyOps(T, wandOnly) {
  let sel = new Uint8Array(T.nT);
  for (const o of reg.ops) {
    if (wandOnly && o.kind !== 'wand' && o.kind !== 'part') continue;
    if (o.kind === 'wand') {
      const list = wandFaces(T, o);
      if (o.op === 'sub') {
        // Subtract only the clicked connected piece, not everything the magic wand finds there
        if (!sel[o.face]) { for (const f of list) sel[f] = 0; continue; }
        const faces = new Uint8Array(T.nT); for (const f of list) faces[f] = 1;
        // Each click has its own tolerance. Alt+click on something selected therefore also removes the whole
        // area of earlier clicks that selected this spot, otherwise a large remainder would stay after "selected
        // too much" with a smaller tolerance. This applies only to earlier clicks with a LARGER tolerance than
        // this Alt-click; with equal tolerance it would remove whole earlier click areas.
        const ot = opTol(o);
        for (const q of reg.ops) { if (q === o) break; if (q.kind === 'wand' && q.op !== 'sub' && q.wf && q.wfT === T.uid && (window.__subOld9 || opTol(q) > ot)) { const ql = q.wf; let has = false; for (let i = 0; i < ql.length; i++) if (ql[i] === o.face) { has = true; break; } if (has) for (const f of ql) faces[f] = 1; } }
        const q = [o.face]; const hit = new Uint8Array(T.nT); hit[o.face] = 1;
        for (let i = 0; i < q.length; i++) { const x = q[i]; for (let k = 0; k < 3; k++) { const g = T.nbr[x * 3 + k]; if (g >= 0 && !hit[g] && faces[g] && sel[g]) { hit[g] = 1; q.push(g); } } }
        for (const f of q) sel[f] = 0;
      } else for (const f of list) sel[f] = 1;
    }
    else for (const f of o.faces) sel[f] = o.op === 'sub' ? 0 : 1;
  }
  return sel;
}
// What the user subtracted via Alt/right-click or the eraser
function subtractedMask(T) {
  const m = new Uint8Array(T.nT); let any = false;
  const tol = 0.5 + Number($('wandTol').value) / 6;
  for (const o of reg.ops) {
    if (o.op !== 'sub') continue; any = true;
    if (o.kind === 'wand') { for (const f of wandFaces(T, o)) m[f] = 1; }
    else for (const f of o.faces) m[f] = 1;
  }
  // What was added again afterwards no longer counts as subtracted
  return any ? m : null;
}
// Edge smoothing may only move the selection at its borders, but must not make whole regions disappear or bring
// back subtracted regions. Check per connected region.
function protectSelection(T, sel, lab, sub) { return R.protectSelection(T, sel, lab, sub); }

function brushBand(T) {
  const rs = reg.ops.filter((o) => o.kind === 'brush' && o.r).map((o) => o.r);
  return Math.max(T.refLen * 2.5, rs.length ? Math.max(...rs) * 0.5 : 0);
}
export async function regionPlanBg(part, T, sel, sub, popt, stale = null) {
  if (getRegionWorker()) {
    try {
      for (let tries = 0; tries < 2; tries++) {
        const msg = { job: 'regionPlan', key: T.uid, sel: Uint8Array.from(sel), sub: sub ? Uint8Array.from(sub) : null, opt: popt }, tr = [msg.sel.buffer];
        if (sub) tr.push(msg.sub.buffer);
        if (regionWorkerKey !== T.uid || tries) { const a = meshArrays(part.m); msg.lo = a; tr.push(a.pos.buffer, a.tri.buffer); }
        const r = await regionWorkerCall(msg, tr, null, stale);
        if (r.stale) return null;
        regionWorkerKey = T.uid;
        if (r.needTopo) continue;
        const plan = r.plan; plan.T = plan.pos ? Object.assign({}, T, { pos: plan.pos }) : T; delete plan.pos;
        return plan;
      }
    } catch (e) { console.warn('Trennlinien im Hintergrund fehlgeschlagen, rechne hier weiter', e); }
  }
  return R.regionPipeline(T, sel, sub, popt);
}
// Identity of the magic wand part of the selection (what lies below brush strokes painted afterwards)
export function wandOpsKey(T) { return (T ? T.uid || 0 : 0) + '|' + JSON.stringify(reg.ops.filter((o) => o.kind === 'wand' || o.kind === 'part').map((o) => [o.kind, o.op, o.face, opTol(o), opFol(o), o.faces ? o.faces.length : 0])); }
let regionSeq = 0;
export const OPEN_R = 1.5; // remove spikes narrower than about 3 edge lengths of the working mesh
// Only the stub settings changed: the worker keeps the last plan and works out just the stub again (about a
// second instead of the whole selection); anything else falls back to the full computation. The shown stub has
// already taken over the new size (see stub-handles.js). Changes made while a stub is being worked out are
// gathered: only the newest settings are worked out next, never one after the other.
let restubbing = false, restubAgain = false;
async function restubRegion() {
  const part = state.parts[reg.partIdx], T = part && part.topo;
  if (reg.tool === 'auto' || !reg.plan || (reg.pending && !restubbing) || !T || regionWorkerKey !== T.uid || !getRegionWorker()) return recomputeRegion();
  // the running job is out of date: its result is dropped and the newest settings follow when it is done
  if (restubbing) { restubAgain = true; regionSeq++; return; }
  // pending: cutting waits until the new stub is there
  reg.pending = true; restubbing = true;
  status(tl('Stummel wird berechnet …'), 'busy');
  let r = null, seq = 0, capOpt = null;
  do {
    restubAgain = false; seq = ++regionSeq; capOpt = capOpts();
    window.__restubJobs = (window.__restubJobs || 0) + 1;
    try { r = await regionWorkerCall({ job: 'restub', key: T.uid, line: lineOpts(), capOpt }); } catch (e) { r = null; }
    // a full computation took over in the meantime
    if (!restubbing) return;
  } while (restubAgain && state.parts[reg.partIdx] === part && reg.plan);
  restubbing = false;
  if (seq !== regionSeq || state.parts[reg.partIdx] !== part) return;
  reg.pending = false;
  if (!reg.plan) return;
  if (!r || !r.caps || r.caps.length !== reg.plan.caps.length) { recomputeRegion(); return; }
  if (r.previews) r.caps.forEach((c, i) => { const pv = r.previews[i]; if (pv) capPrevCache.set(capPrevKey(T, capOpt, c), pv); });
  // a handle held right now: shown when it is let go without a change (a change asks for a newer stub)
  whenStubDragEnds(() => {
    if (seq !== regionSeq || state.parts[reg.partIdx] !== part || !reg.plan || r.caps.length !== reg.plan.caps.length) return;
    reg.plan.caps = r.caps;
    renderRegionPanel(); updatePlanePreview();
    status(tl('Stummel angepasst.'), 'ok');
  });
}
export function recomputeRegion() {
  restubbing = false; restubAgain = false;
  const part = state.parts[reg.partIdx];
  if (!part) return;
  prepInsideGrid(part);
  if (reg.tool !== 'auto') {
    if (!reg.ops.length) { reg.sel = reg.lab = reg.plan = null; renderRegionPanel(); updatePlanePreview(); return; }
    const seq = ++regionSeq; reg.pending = true;
    return busy(part.topo ? tl('Wähle aus …') : tl('Analysiere die Oberfläche (nur beim ersten Klick) …'), async () => {
      const t0 = performance.now();
      const T = topoOf(part);
      if (reg.ops.some((o) => o.kind === 'wand')) { await new Promise((r) => setTimeout(r, 0)); await ensureWandCache(part, T); }
      // Clicked again or switched part in the meantime: the newer call computes
      if (seq !== regionSeq || state.parts[reg.partIdx] !== part) return;
      const tS = performance.now();
      reg.sel = applyOps(T); const tA = performance.now();
      let any = false; for (let f = 0; f < T.nT; f++) if (reg.sel[f]) { any = true; break; }
      if (!any) { reg.pending = false; reg.lab = reg.plan = null; renderRegionPanel(); updatePlanePreview(); status(tl('Auswahl ist leer.'), 'info'); return; }
      const onlyPaint = reg.ops.every((o) => o.kind === 'brush' || o.kind === 'lasso');
      // Snapping, protecting, spike removal and separation lines run in the worker, so the window stays
      // responsive. Brush and lasso are taken over exactly (what is painted stays painted).
      const popt = { noPlan: !!reg.paint, snap: $('snapEdge').checked && !onlyPaint, follow: Number($('follow').value) / 100, openR: T.refLen * OPEN_R, line: lineOpts(),
        // Only what still applies after all clicks: a later magic wand Alt-click on painted areas really
        // subtracts them
        capOpt: capOpts(),
        overrides: reg.ops.filter((o) => o.kind === 'lasso' || o.kind === 'brush').map((o) => ({ faces: Int32Array.from(o.faces.filter((f) => (reg.sel[f] === 1) === (o.op !== 'sub'))), op: o.op, exact: o.kind === 'lasso' && Array.isArray(o.straight) })) };
      // Magic wand selects, then brush/lasso. Only what the magic wand selected snaps, exactly as displayed
      // before. Painted areas are added on top unchanged, so the selection does not shift or fall apart into
      // pieces.
      if (popt.snap && !onlyPaint && popt.overrides.length && !window.__paintSnapOld) popt.snapSel = applyOps(T, true);
      const sub = subtractedMask(T); const tB = performance.now();
      const baseKey = wandOpsKey(T), wandOnly = reg.ops.every((o) => o.kind === 'wand' || o.kind === 'part');
      window.__regionPlans = (window.__regionPlans || 0) + 1;
      const plan = await regionPlanBg(part, T, reg.sel, sub, popt, () => seq !== regionSeq);
      if (seq !== regionSeq || state.parts[reg.partIdx] !== part || !plan) return;
      const tC = performance.now();
      reg.pending = false; reg.plan = plan;
      // Keep the snapped magic wand part: brush strokes painted on top are shown exactly over it
      if (plan.wandLab || (wandOnly && plan.lab)) reg.wandBase = { key: baseKey, lab: plan.wandLab || Uint8Array.from(plan.lab) };
      if (plan.previews) plan.caps.forEach((c, i) => { const pv = plan.previews[i]; if (pv) capPrevCache.set(capPrevKey(T, popt.capOpt, c), pv); });
      reg.lab = reg.plan.lab; const tP = performance.now();
      reg.capTypes = initCapTypes(reg.plan.caps);
      renderRegionPanel(); const tR = performance.now();
      const tU = performance.now(); updatePlanePreview(); window.__prevMs = Math.round(performance.now() - tU);
      const n = reg.plan.caps.length, ms = Math.round(performance.now() - t0);
      window.__regTimes = [tA - t0, tP - tA, tR - tP, performance.now() - tR].map(Math.round); window.__regDetail = { sync: performance.now() - tS - (tC - tB), nOps: reg.ops.length, ops: tA - t0, refine: tB - tA, protect: tC - tB, plan: tP - tC, caps: n };
      if (reg.paint) status(tl('Ausgewählt ({ms} ms). Links auf ein Filament klicken, dann wird die Auswahl damit eingefärbt. Umschalt+Klick nimmt weitere Flächen dazu.', { ms }), 'ok');
      else if (!n) status(tl('Die Auswahl umfasst das ganze Teil, es gibt nichts abzutrennen. Mit Alt+Klick etwas abziehen oder die Reichweite senken.'), 'warn');
      else {
        // Make the "Do not go beyond detected parts" checkbox informative: did the cross-check intervene, or was
        // it not ready yet?
        const lo = reg.ops[reg.ops.length - 1], g = lo && lo.kind === 'wand' ? (lo.redirected ? ' ' + tl('Gegenprobe hat eingegriffen: auf das erkannte Bauteil begrenzt.') : lo.guardWait ? ' ' + tl('Gegenprobe noch nicht aktiv, die Bauteile werden noch erkannt.') : '') : '';
        const pn = pathPreviewNote();
        status(tln(n, 'Ausgewählt, 1 Trennlinie ({ms} ms).', 'Ausgewählt, {n} Trennlinien ({ms} ms).', { ms }) + g + ' ' + (pn || tl('Passt die Auswahl, links die Schnittfläche wählen und schneiden.')), pn ? 'warn' : 'ok');
      }
    });
  }
  if (!reg.seeds.some((s) => s.label === 1)) { reg.lab = null; reg.plan = null; renderRegionPanel(); updatePlanePreview(); status(tl('Mindestens einen grünen Punkt (Auswählen) auf das Teil setzen, das abgetrennt werden soll.'), 'info'); return; }
  busy(part.topo ? tl('Suche die Trennlinie …') : tl('Analysiere die Oberfläche (nur beim ersten Klick) …'), () => {
    const t0 = performance.now();
    const tm = [];
    const T = topoOf(part); tm.push(performance.now());
    reg.lab = R.fillHoles(T, R.segment(T, reg.seeds, { follow: Number($('follow').value) / 100 }), 0.03); tm.push(performance.now());
    reg.plan = R.planRegionCutSafe(T, reg.lab, lineOpts()); reg.lab = reg.plan.lab; tm.push(performance.now());
    const n = reg.plan.caps.length;
    reg.capTypes = initCapTypes(reg.plan.caps);
    renderRegionPanel();
    updatePlanePreview(); tm.push(performance.now());
    console.info('Zeiten Bereich (ms): Topo/Segment/Plan/Vorschau', [t0, ...tm].map((v, i, a) => i ? Math.round(v - a[i - 1]) : 0).slice(1).join(' / '));
    const ms = Math.round(performance.now() - t0);
    if (!n) status(tl('Keine Trennlinie gefunden. Einen roten Punkt (Ausschließen) auf den Teil setzen, der dranbleiben soll.'), 'warn');
    else status(tln(n, '1 Trennlinie gefunden ({ms} ms). Weitere Punkte setzen, um die Linie zu korrigieren, oder unten die Schnittflächen einstellen.', '{n} Trennlinien gefunden ({ms} ms). Weitere Punkte setzen, um die Linie zu korrigieren, oder unten die Schnittflächen einstellen.', { ms }), 'ok');
  });
}
export function setRegionWorkerKey(v) { regionWorkerKey = v; return v; }
export function setKeepRegion(v) { keepRegion = v; return v; }
// Drop the result of a selection that is still being computed (the selection was put aside meanwhile)
export function cancelRegionJob() { regionSeq++; reg.pending = false; }

// Wire up event handlers and initial state; called once from app.js
export function setupRegionTool() {
  document.querySelectorAll('[data-seed]').forEach((b) => (b.onclick = () => {
    reg.addMode = Number(b.dataset.seed);
    document.querySelectorAll('[data-seed]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  }));
  $('autoPartsBtn').onclick = () => runAutoParts();
  $('autoPartsHide').onclick = () => { asug.hidden = !asug.hidden; renderAutoPanel(); };
  $('autoFine').oninput = () => { $('autoFineVal').textContent = AUTO_FINE_NAMES[autoFine() - 1]; };
  $('autoFine').onchange = () => { $('autoFineVal').textContent = AUTO_FINE_NAMES[autoFine() - 1]; if (asug.parts.length || asug.partIdx >= 0) runAutoParts(); };
  $('smoothCut').onchange = () => { if (reg.ops.length || reg.seeds.length) recomputeRegion(); };
  document.querySelectorAll('[data-cutkind]').forEach((b) => (b.onclick = () => setCutKind(b.dataset.cutkind)));
  $('cutFace').onchange = () => syncCutKind();
  syncCutKind();
  const stubChanged = () => { syncStubFine(); stubFollowFields(); if (rc.active) recutChanged(); else if ($('cutFace').value === 'plane' && (reg.ops.length || reg.seeds.length)) restubRegion(); };
  for (const id of ['cutDepth', 'cutAngle', 'cutTiltF', 'cutTiltS', 'cutSize', 'cutShape', 'cutShiftS', 'cutShiftV', 'cutRectW', 'cutRectH', 'cutRectRot']) {
    $(id).onchange = stubChanged;
    $(id).addEventListener('input', () => { syncStubFine(); stubFollowFields(); });
  }
  // back to the automatic place: the middle of the material that can hold the stub
  $('cutCenter').onclick = () => { if (Number($('cutShiftS').value) === 0 && Number($('cutShiftV').value) === 0) return; $('cutShiftS').value = '0'; $('cutShiftV').value = '0'; stubChanged(); };
  $('cutStubFine').addEventListener('toggle', () => updatePlanePreview());
  $('follow').onchange = () => { if (reg.seeds.length || reg.ops.length) recomputeRegion(); };
  $('wandTol').oninput = () => { const v = Number($('wandTol').value); $('wandTolVal').textContent = v === 0 ? tl('Auto') : (v > 0 ? tl('größer +{v}', { v }) : tl('kleiner −{v}', { v: -v })); };
  // What is selected always stays as it is. The slider applies only to the next clicks, e.g. to add a neighbouring
  // part with a smaller tolerance without changing the existing selection.
  $('wandTol').onchange = () => {
    if (reg.ops.some((o) => o.kind === 'wand')) status(tl('Neue Reichweite gilt für den nächsten Klick. Bereits Markiertes bleibt, wie es ist.'), 'info');
  };
  $('snapEdge').onchange = () => { if (reg.ops.length) recomputeRegion(); };
}
