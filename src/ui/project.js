// Project files and autosave (IndexedDB)
import { zipSync } from 'three/addons/libs/fflate.module.js';
import * as C from '../core.js';
import { $, busy, fmt, reportError, safeFileName, state, status } from './context.js';
import { clearRegion, syncCutKind } from './region-tool.js';
import { assignConnParams, CONN_TYPES, connParams, connState, effectiveConn, setConnState, setShownConn, showConnFields, shownConn, updateConnBox } from './connectors.js';
import { CONN_FIELDS, connSnapshot, gcParts, updateUndoButtons } from './history.js';
import { recutEnd } from './recut.js';
import { fromArrays, hiArrays, meshArrays, partTriCount } from './mesh.js';
import { renderPalette, savePalette, MAX_PALETTE } from './paint.js';
import { buildPartMesh, explodeCache, explodeMax, frameCamera, rebuildMeshes, setExplodeCache } from './view.js';
import { partNo, seamNo, setPartNo, setSeamNo } from './parts.js';
import { saveExport } from './export.js';
import { clearSuggestions } from './suggest.js';
import { refreshAll, setMode } from './modes.js';
import { printerSave, printerSync } from './printer.js';
import { getWorker, workerCall } from './workers.js';
import { jrecsOf } from './joint-tool.js';
import { tl, tln, tlNum, locale } from '../i18n.js';

// ---------- Save and load projects ----------
// A ".schnittwerk" file (ZIP): projekt.json with names, colours, settings, and per part the meshes as binary
// data (working mesh, for large models also the full-resolution original, colouring). Packing and unpacking run
// in the worker, so the window stays responsive. The undo history is not saved.
const PROJ_FORMAT = 'schnittwerk-projekt', PROJ_VERSION = 1;
const PROJ_FIELDS = ['connKey', 'connAutoSize', 'jointNum', 'wandGuard', 'wandTol', 'brushSize', 'follow', 'snapEdge', 'smoothCut', 'cutFace', 'cutDepth', 'cutAngle', 'cutTiltF', 'cutTiltS', 'cutShape', 'cutSize', 'cutShiftS', 'cutShiftV', 'cutRectW', 'cutRectH', 'cutRectRot', 'chopConn', 'pickRadius', 'closed', 'gap', 'dtTeeth', 'dtDepth', 'jointGhost', 'explodeMode', 'explode', 'maxTri', 'splitBodies', 'bvx', 'bvy', 'bvz', 'bvMargin', 'printer'];
function projectData() {
  const files = {}, add = (name, arr) => { files[name] = arr; return name; };
  // Built-in connectors that can still be changed: settings, zone and the material before, once per record
  const recs = [], recIdx = new Map();
  const recRef = (rec) => {
    if (recIdx.has(rec)) return recIdx.get(rec);
    const k = recs.length, d = `verbinder${k + 1}/`, arr = (n, a) => (a ? { pos: add(d + n + '.pos', a.pos), tri: add(d + n + '.tri', a.tri) } : null);
    const { zone, before, dowel, ...rest } = rec;
    recs.push({ ...rest, dowel: dowel ? state.dowels.indexOf(dowel) : -1, zone: arr('zone', zone), before: { A: { hi: arr('a', before.A.hi), lo: arr('a-lo', before.A.lo) }, B: { hi: arr('b', before.B.hi), lo: arr('b-lo', before.B.lo) } } });
    recIdx.set(rec, k); return k;
  };
  const parts = state.parts.map((p, i) => {
    const lo = meshArrays(p.m), hi = hiArrays(p), d = `teil${i + 1}/`;
    return { name: p.name, color: p.color, conn: !!p.conn, userOff: p.userOff || null, plateOff: p.plateOff || null, rotQ: p.rotQ || null, dirMode: p.dirMode || 0,
      lo: { pos: add(d + 'lo.pos', lo.pos), tri: add(d + 'lo.tri', lo.tri) },
      hi: hi ? { pos: add(d + 'hi.pos', hi.pos), tri: add(d + 'hi.tri', hi.tri) } : null,
      paint: p.paint ? add(d + 'farbe', p.paint) : null, jrecs: jrecsOf(p).map((e) => ({ rec: recRef(e.rec), role: e.role })) };
  });
  const dowels = state.dowels.map((x, i) => { const a = meshArrays(x.m); return { count: x.count, r: x.r, label: x.label, pos: add(`duebel${i + 1}.pos`, a.pos), tri: add(`duebel${i + 1}.tri`, a.tri) }; });
  const fields = {}; for (const id of PROJ_FIELDS) { const e = $(id); if (e) fields[id] = e.type === 'checkbox' ? e.checked : e.value; }
  const meta = { format: PROJ_FORMAT, version: PROJ_VERSION, app: 'Schnittwerk 3D', saved: new Date().toISOString(),
    modelName: state.modelName, modelCenter: state.modelCenter, modelDiag: state.modelDiag, selected: state.selected,
    nextColor: state.nextColor, partNo, seamNo, palette: state.palette, paintSlot: state.paintSlot, conn: connSnapshot(), fields, parts, dowels, jrecs: recs };
  return { meta, files };
}
export function saveProject() {
  if (!state.parts.length) { status(tl('Noch kein Modell geladen, es gibt nichts zu speichern.'), 'info'); return; }
  if (state.working) { status(tl('Bitte warten, bis die laufende Berechnung fertig ist, dann speichern.'), 'info'); return; }
  const name = `${state.modelName}.schnittwerk`;
  return busy(tl('Speichere das Projekt …'), () => {
    const { meta, files } = projectData();
    const tri = state.parts.reduce((s, p) => s + partTriCount(p), 0);
    return saveExport({ job: 'project', kind: 'save', meta, files }, name, 'application/zip',
      tln(state.parts.length, '1 Teil', '{n} Teile') + ', ' + tl('{n} Dreiecke', { n: tlNum(tri) }),
      () => packProject(meta, files)).then((ok) => { if (ok !== false) autosaveAfterSave(); });
  });
}
function packProject(meta, files) {
  const z = { 'projekt.json': new TextEncoder().encode(JSON.stringify(meta, null, 1)) };
  for (const [k, a] of Object.entries(files)) z[k] = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  return zipSync(z, { level: 1 });
}
// Values from a project file are checked before use: it may come from anyone
function partName(v, i) { return typeof v === 'string' && v.trim() ? v.slice(0, 60) : tl('Teil {n}', { n: i + 1 }); }
function nums(v, n) { return Array.isArray(v) && v.length === n && v.every(Number.isFinite) ? v.slice() : null; }
export async function loadProject(f) {
  if (state.working) { status(tl('Bitte warten, bis die laufende Berechnung fertig ist.'), 'info'); return; }
  status(tl('Öffne das Projekt {name} …', { name: f.name }), 'busy');
  state.working = true; document.body.classList.add('is-busy', 'working');
  try {
    const buf = await f.arrayBuffer();
    const r = await workerCall({ job: 'project', kind: 'load', buf }, [buf]);
    const meta = r.meta, F = r.files;
    if (!meta || meta.format !== PROJ_FORMAT) throw new Error(tl('Das ist keine Schnittwerk-Projektdatei.'));
    if (meta.version > PROJ_VERSION) throw new Error(tl('Die Projektdatei stammt aus einer neueren Version von Schnittwerk. Bitte das Programm aktualisieren.'));
    const get = (k) => { const a = typeof k === 'string' && Object.hasOwn(F, k) ? F[k] : null; if (!ArrayBuffer.isView(a)) throw new Error(tl('Die Projektdatei ist unvollständig ({k} fehlt).', { k })); return a; };
    const parts = [];
    if (!Array.isArray(meta.parts) || !meta.parts.length) throw new Error(tl('Das ist keine Schnittwerk-Projektdatei.'));
    for (const q of meta.parts) {
      await new Promise((res) => setTimeout(res, 0)); // part by part, so the window stays responsive
      const lo = { pos: get(q.lo.pos), tri: get(q.lo.tri) };
      const m = fromArrays(lo);
      const hi = q.hi ? { mesh: { pos: get(q.hi.pos), tri: get(q.hi.tri) }, man: null } : null;
      const paint = q.paint ? get(q.paint) : null; // same triangle order as saved
      // A single pull is a distance along a direction the view works out again, so it is not restored
      parts.push({ m, hi, paint, name: partName(q.name, parts.length), color: (Number(q.color) >>> 0) & 0xffffff, conn: !!q.conn, userOff: nums(q.userOff, 3), plateOff: nums(q.plateOff, 3), rotQ: nums(q.rotQ, 4), dirMode: [1, 2, 3].includes(Number(q.dirMode)) ? Number(q.dirMode) : 0, mesh: null, _disp: r.disp ? r.disp[parts.length] : null });
    }
    const dowels = (Array.isArray(meta.dowels) ? meta.dowels : []).map((d) => ({ m: fromArrays({ pos: get(d.pos), tri: get(d.tri) }), count: d.count, r: d.r, label: d.label }));
    // Built-in connectors that can still be changed (older project files have none)
    const arr = (q) => (q ? { pos: get(q.pos), tri: get(q.tri) } : undefined);
    const recs = (Array.isArray(meta.jrecs) ? meta.jrecs : []).map((q) => ({ ...q, dowel: Number.isInteger(q.dowel) ? dowels[q.dowel] || null : null, zone: arr(q.zone), before: { A: { hi: arr(q.before.A.hi), lo: arr(q.before.A.lo) }, B: { hi: arr(q.before.B.hi), lo: arr(q.before.B.lo) } } }));
    meta.parts.forEach((q, i) => { parts[i].jrecs = (q.jrecs || []).filter((e) => e && Number.isInteger(e.rec) && recs[e.rec]).map((e) => ({ rec: recs[e.rec], role: e.role, m: parts[i].m })); });
    // From here on the project is taken over
    recutEnd();
    clearSuggestions(); clearRegion();
    state.parts = parts; state.dowels = dowels; state.history = []; state.redo = []; state.pts = []; state.planePins = null;
    state.selected = Math.min(meta.selected || 0, parts.length - 1); state.picked = false; state.nextColor = meta.nextColor || parts.length; setPartNo(meta.partNo || parts.length); setSeamNo(meta.seamNo || 0);
    state.modelName = safeFileName(typeof meta.modelName === 'string' ? meta.modelName : f.name.replace(/\.[^.]+$/, '')); state.modelCenter = meta.modelCenter || [0, 0, 0]; state.modelDiag = meta.modelDiag || 100;
    setExplodeCache({ key: '', dirs: null });
    if (Array.isArray(meta.palette) && meta.palette.length >= 2 && meta.palette.every((c) => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c))) { state.palette = meta.palette.slice(0, MAX_PALETTE); state.paintSlot = Math.min(meta.paintSlot ?? 1, state.palette.length - 1); savePalette(); }
    for (const [id, v] of Object.entries(meta.fields || {})) { const e = PROJ_FIELDS.includes(id) ? $(id) : null; if (!e || id === 'explode' || id === 'scale' || (typeof v !== 'string' && typeof v !== 'boolean' && typeof v !== 'number')) continue; if (e.type === 'checkbox') e.checked = !!v; else e.value = v; }
    if (meta.conn) { for (const [id, v] of Object.entries(meta.conn.f || {})) if (CONN_FIELDS.includes(id) && $(id) && typeof v === 'string') $(id).value = v; for (const k of Object.keys(connParams)) assignConnParams(k, (meta.conn.params || {})[k]); setShownConn(''); showConnFields(CONN_TYPES.includes(effectiveConn()) ? effectiveConn() : 'dowel'); updateConnBox(); setConnState(connSnapshot()); }
    $('printer').dataset.want = $('printer').value; printerSync(); printerSave();
    syncCutKind();
    $('explode').max = explodeMax(); $('explode').value = meta.fields && meta.fields.explode != null ? meta.fields.explode : 0;
    for (const p of parts) { buildPartMesh(p); await new Promise((res) => setTimeout(res, 0)); }
    rebuildMeshes(); frameCamera(); refreshAll(); renderPalette(); updateUndoButtons();
    if (state.mode !== 'plane' && state.mode !== 'contour') setMode('plane');
    const tri = parts.reduce((s, p) => s + partTriCount(p), 0), b = state.parts.map((p) => C.bbox(p.m));
    const mn = [0, 1, 2].map((k) => Math.min(...b.map((x) => x.min[k]))), mx = [0, 1, 2].map((k) => Math.max(...b.map((x) => x.max[k])));
    $('modelInfo').textContent = `${f.name}: ${fmt(mx[0] - mn[0])} × ${fmt(mx[1] - mn[1])} × ${fmt(mx[2] - mn[2])} mm · ${tln(parts.length, '1 Teil', '{n} Teile')} · ${tl('{n} Dreiecke', { n: tlNum(tri) })}${parts.some((p) => p.hi) ? ' ' + tl('(Original)') : ''}`;
    $('modelInfo').title = '';
    status(tl('Projekt {name} geöffnet: {parts}. Rückgängig beginnt ab hier neu.', { name: f.name, parts: tln(parts.length, '1 Teil', '{n} Teile') + (dowels.length ? ', ' + tl('{n} Dübel', { n: dowels.reduce((s, d) => s + (d.count || 0), 0) }) : '') }), 'ok');
  } catch (e) { reportError(e); }
  finally { state.working = false; document.body.classList.remove('is-busy', 'working'); gcParts(); }
}
// ---------- Autosave ----------
// Every 3 minutes, if something changed since the last snapshot and nothing is computing: pack the project in
// the worker and store it in the app's storage (IndexedDB). Only the last 3 snapshots per model are kept;
// anything older than 14 days is removed. After a normal save or a clean exit the snapshots of this model are
// deleted. After a crash, the next start offers to open the latest snapshot.
const AS_DB = 'schnittwerk-autosave', AS_KEEP = 3, AS_EVERY = 3 * 60 * 1000, AS_MAXAGE = 14 * 864e5;
let asDirty = false, asBusy = false, asLastHist = -1;
function asOpen() {
  return new Promise((res, rej) => { try { const r = indexedDB.open(AS_DB, 1); r.onupgradeneeded = () => r.result.createObjectStore('staende', { keyPath: 'id', autoIncrement: true }); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); } catch (e) { rej(e); } });
}
async function asTx(mode, fn) {
  const db = await asOpen();
  try { return await new Promise((res, rej) => { const tx = db.transaction('staende', mode), st = tx.objectStore('staende'); let out; const r = fn(st); if (r) r.onsuccess = () => { out = r.result; }; tx.oncomplete = () => res(out); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error); }); }
  finally { db.close(); }
}
export const asList = () => asTx('readonly', (st) => st.getAll());
async function asDelete(pred) { const all = await asList(); const ids = all.filter(pred).map((x) => x.id); if (ids.length) await asTx('readwrite', (st) => { ids.forEach((id) => st.delete(id)); }); return ids.length; }
export async function autosaveNow(force = false) {
  if (asBusy || state.working || !state.parts.length) return false;
  if (!force && (!asDirty || !state.history.length)) return false;
  asBusy = true; const t0 = performance.now();
  try {
    const { meta, files } = projectData();
    const z = getWorker() ? (await workerCall({ job: 'project', kind: 'save', meta, files, quiet: true })).data : packProject(meta, files);
    const data = z instanceof Uint8Array ? z : new Uint8Array(z);
    await asTx('readwrite', (st) => st.add({ model: state.modelName, saved: Date.now(), bytes: data.byteLength, parts: state.parts.length, data }));
    asDirty = false;
    const all = await asList(), mine = all.filter((x) => x.model === state.modelName).sort((a, b) => b.saved - a.saved);
    const drop = new Set([...mine.slice(AS_KEEP).map((x) => x.id), ...all.filter((x) => Date.now() - x.saved > AS_MAXAGE).map((x) => x.id)]);
    if (drop.size) await asTx('readwrite', (st) => { drop.forEach((id) => st.delete(id)); });
    try { localStorage.setItem('schnittwerk.autosave.clean', ''); } catch {}
    window.__autosaveMs = Math.round(performance.now() - t0);
    return true;
  } catch (e) { console.warn('Zwischenspeichern fehlgeschlagen', e); return false; }
  finally { asBusy = false; }
}
// Restart for a language change: the snapshot just written is opened again on the next start, without asking
let reopenOnStart = false;
export function setReopenOnStart(model) {
  reopenOnStart = true;
  try { localStorage.setItem('schnittwerk.reopen', model || ''); } catch { /* storage unavailable */ }
}
async function autosaveAfterSave() { try { await asDelete((x) => x.model === state.modelName); asDirty = false; } catch {} }
async function autosaveOffer() {
  let clean = '', reopen = null;
  try { clean = localStorage.getItem('schnittwerk.autosave.clean') || ''; reopen = localStorage.getItem('schnittwerk.reopen'); localStorage.removeItem('schnittwerk.reopen'); } catch {}
  try {
    if (reopen !== null) {
      const x = (await asList()).filter((s) => s.model === reopen).sort((a, b) => b.saved - a.saved)[0];
      if (x) {
        // the geometry kernel must be ready before the parts can be rebuilt
        for (let i = 0; i < 300 && !document.body.classList.contains('app-ready'); i++) await new Promise((r) => setTimeout(r, 200));
        await loadProject({ name: `${x.model}.schnittwerk`, arrayBuffer: async () => x.data.buffer.slice(x.data.byteOffset, x.data.byteOffset + x.data.byteLength) });
        state.modelName = safeFileName(x.model);
        status(tl('Sprache gewechselt, die Arbeit ist wieder geöffnet. Rückgängig beginnt ab hier neu.'), 'ok');
        return;
      }
    }
    if (clean) await asDelete((x) => x.model === clean);
    try { localStorage.setItem('schnittwerk.autosave.clean', ''); } catch {}
    const all = (await asList()).sort((a, b) => b.saved - a.saved);
    if (!all.length) return;
    const x = all[0], d = new Date(x.saved);
    $('autosaveText').textContent = tl('Automatisch gespeicherter Stand gefunden: {model}, {date} {time} Uhr, {parts} ({mb} MB). Das Programm wurde zuletzt nicht normal beendet.', { model: x.model, date: d.toLocaleDateString(locale), time: d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }), parts: tln(x.parts, '1 Teil', '{n} Teile'), mb: (x.bytes / 1048576).toFixed(0) });
    $('autosaveBar').hidden = false;
    $('autosaveOpen').onclick = async () => { $('autosaveBar').hidden = true; await loadProject({ name: `${x.model} (${tl('automatisch gespeichert')}).schnittwerk`, arrayBuffer: async () => x.data.buffer.slice(x.data.byteOffset, x.data.byteOffset + x.data.byteLength) }); state.modelName = x.model; };
    $('autosaveDrop').onclick = async () => { $('autosaveBar').hidden = true; await asDelete(() => true); status(tl('Automatisch gespeicherte Stände verworfen.'), 'info'); };
  } catch (e) { console.warn('Zwischenspeicher nicht lesbar', e); }
}

// Wire up event handlers and initial state; called once from app.js
export function setupProject() {
  $('saveProj').onclick = () => saveProject();
  setInterval(() => autosaveNow(), AS_EVERY);
  // Detect changes: every editing step ends up in the history (undo)
  setInterval(() => { const n = state.history.length + state.redo.length * 1000 + state.parts.length * 1e6; if (n !== asLastHist) { if (asLastHist >= 0) asDirty = true; asLastHist = n; } }, 2000);
  // Clean exit: delete this model's snapshots on the next start (deleting reliably is not possible in
  // beforeunload)
  window.addEventListener('beforeunload', () => { if (reopenOnStart) return; try { localStorage.setItem('schnittwerk.autosave.clean', state.modelName || ''); } catch {} });
  setTimeout(autosaveOffer, 1500);
}
