// Cut suggestions: click on the model, ranked cut proposals and fine tuning
import * as THREE from 'three';
import * as C from '../core.js';
import { $, busy, fmt, state, status, W } from './context.js';
import { getRegionWorker, regionWorkerCall } from './region-tool.js';
import { previewGroup } from './scene.js';
import { geomFromArrays, geomFromManifold, meshArrays } from './mesh.js';
import { renderPalette } from './paint.js';
import { rebuildMeshes } from './view.js';
import { fastIntersect, ray } from './pointer.js';
import { cur, renderPartList } from './parts.js';
import { updatePlanePreview } from './cut-plane.js';
import { tl } from '../i18n.js';

const SUG_COLORS = [0xff5a36, 0x9b5de5, 0x00a6a6, 0xf2a900, 0x3a86ff];
export const sug = { seq: 0, tuneSeq: 0, list: [], sel: 0, hit: null, M: null, partIdx: -1, base: null, pinsKey: '', pins: [], meshes: null };
const markerMat = new THREE.MeshBasicMaterial({ color: 0xff5a36, depthTest: false });

export function clearSuggestions() {
  sug.list.forEach((c) => C.freeSuggestion(c));
  sug.list = []; sug.sel = 0; sug.hit = null; sug.M = null; sug.partIdx = -1; sug.pins = []; sug.pinsKey = '';
  disposePreviewMeshes();
  state.parts.forEach((p) => { if (p.mesh) p.mesh.visible = !p.hidden; });
  renderSuggestionList();
  previewGroup.clear();
}
function disposePreviewMeshes() {
  if (sug.meshes) { for (const m of sug.meshes) { m.geometry.dispose(); } sug.meshes = null; }
}

export function pickAt(idx, hit) {
  if (idx !== state.selected) { state.selected = idx; rebuildMeshes(); renderPartList(); renderPalette(); $('selName').textContent = cur().name; }
  const part = state.parts[idx];
  const off = part.mesh.position;
  const P = hit.point.clone().sub(off);
  const n = hit.face.normal.clone().normalize();
  // Extend the view ray through the model: where does it exit on the other side? The midpoint lies inside, below
  // the clicked spot, and is the search point.
  const dir = ray.ray.direction.clone().normalize();
  const ex = fastIntersect(new THREE.Ray(hit.point.clone().addScaledVector(dir, 0.01), dir), [part.pick || part.mesh], 0.05);
  let M;
  if (ex) M = hit.point.clone().add(ex.point).multiplyScalar(0.5).sub(off);
  else M = P.clone().addScaledVector(n, -1);
  const radiusUI = Number($('pickRadius').value);
  const seq = ++sug.seq;
  busy(tl('Erkenne Kontur an der markierten Stelle …'), async () => {
    const t0 = performance.now();
    sug.list.forEach((c) => C.freeSuggestion(c)); sug.list = []; renderSuggestionList(); disposePreviewMeshes(); previewGroup.clear();
    const opts = radiusUI > 0 ? { radius: radiusUI } : {};
    let cands;
    const r = await sugCall(part, { mode: 'list', hit: P.toArray(), M: M.toArray(), opts });
    if (seq !== sug.seq) return;
    const tCall = performance.now() - t0;
    if (r) { cands = r.cands; window.__sugTimes = { worker: r.ms, ensure: r.ensureMs, call: Math.round(tCall) }; }
    else { cands = []; status(tl('Die Engstellen-Suche braucht die Hintergrund-Berechnung, die hier nicht verfügbar ist.'), 'error'); }
    sug.list = cands.map((c, i) => ({ ...c, color: SUG_COLORS[i % SUG_COLORS.length], base: { normal: c.normal, point: c.point } }));
    sug.sel = 0; sug.hit = P.toArray(); sug.M = M.toArray(); sug.partIdx = idx; sug.pinsKey = '';
    resetTune();
    renderSuggestionList();
    updatePlanePreview();
    const ms = Math.round(performance.now() - t0);
    if (window.__sugTimes) window.__sugTimes.total = ms;
    if (!sug.list.length) status(tl('An dieser Stelle wurde kein sinnvoller Schnitt gefunden. Etwas weiter in den Körper klicken oder den Suchbereich vergrößern.'), 'warn');
    else status(tl('{n} Schnittvorschläge in {time}. Vorschlag in der Liste wählen, die Vorschau zeigt den abgetrennten Teil.', { n: sug.list.length, time: ms < 1000 ? ms + ' ms' : fmt(ms / 1000, 1) + ' s' }), 'ok');
  });
}

// Neck finder in the worker: the working mesh is kept in the worker once, results are triangle lists. Without a
// worker returns null and the caller computes it itself.
const manIds = new WeakMap(); let manSeq = 0;
const manKey = (m) => { if (!manIds.has(m)) manIds.set(m, 'm' + (++manSeq)); return manIds.get(m); };
export async function sugCall(part, msg) {
  if (!getRegionWorker()) return null;
  const key = manKey(part.m);
  try {
    const ts = performance.now();
    let r = await regionWorkerCall({ job: 'suggest', key, ...msg });
    window.__sugCall1 = Math.round(performance.now() - ts);
    if (r.needBody) { const a = meshArrays(part.m); r = await regionWorkerCall({ job: 'suggest', key, lo: { pos: a.pos, tri: a.tri }, ...msg }, [a.pos.buffer, a.tri.buffer]); }
    return r.needBody ? null : r;
  } catch (e) { console.warn('Engstelle im Hintergrund fehlgeschlagen', e); return null; }
}
const sugGeom = (x) => (x.pos ? geomFromArrays(x) : geomFromManifold(x));

function suggestionText(c) {
  const st = c.stats;
  const sideRatio = c.branchVol / (c.branchVol + c.restVol);
  return tl('Schnittfläche {a} cm² · {w} × {d} mm · trennt {v} cm³ ab ({p} %)', { a: fmt(st.area / 100), w: fmt(st.width, 0), d: fmt(st.depth, 0), v: fmt(c.branchVol / 1000), p: Math.round(sideRatio * 100) });
}

function renderSuggestionList() {
  const ul = $('sugList');
  if (!ul) return;
  ul.textContent = '';
  $('sugEmpty').hidden = sug.list.length > 0;
  $('sugTools').hidden = sug.list.length === 0;
  sug.list.forEach((c, i) => {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.className = 'sug' + (i === sug.sel ? ' sel' : '');
    b.setAttribute('aria-pressed', String(i === sug.sel));
    const sw = document.createElement('span'); sw.className = 'sw'; sw.style.background = '#' + c.color.toString(16).padStart(6, '0');
    const t = document.createElement('span'); t.className = 'sugtitle'; t.textContent = c.label;
    const badge = document.createElement('span'); badge.className = 'chip ' + (c.split.local ? 'fits' : 'rotated');
    badge.textContent = c.split.local ? tl('nur dieser Bereich') : tl('ganz durch');
    badge.title = c.split.local ? tl('Trennt nur den markierten Bereich ab, der Rest bleibt ganz') : tl('Die Ebene trennt das Modell auch an anderen Stellen');
    const d = document.createElement('span'); d.className = 'sugdesc'; d.textContent = suggestionText(c);
    b.append(sw, t, badge, d);
    b.onclick = () => { sug.sel = i; sug.pinsKey = ''; resetTune(); renderSuggestionList(); updatePlanePreview(); };
    li.append(b);
    ul.append(li);
  });
}

function resetTune() { ['tuneShift', 'tuneA', 'tuneB'].forEach((id) => { $(id).value = 0; }); updateTuneLabels(); }
function updateTuneLabels() {
  $('tuneShiftVal').textContent = fmt(Number($('tuneShift').value)) + ' mm';
  $('tuneAVal').textContent = $('tuneA').value + '°';
  $('tuneBVal').textContent = $('tuneB').value + '°';
}
let tuneTimer = 0;
async function applyTune() {
  const c = sug.list[sug.sel]; if (!c) return;
  const part = state.parts[sug.partIdx]; if (!part) return;
  const bs = C.basisFromW(c.base.normal);
  const a = (Number($('tuneA').value) * Math.PI) / 180, b = (Number($('tuneB').value) * Math.PI) / 180;
  const n = [0, 1, 2].map((k) => bs.w[k] * Math.cos(a) * Math.cos(b) + bs.u[k] * Math.sin(a) * Math.cos(b) + bs.v[k] * Math.sin(b));
  const s = Number($('tuneShift').value);
  const pt = c.base.point.map((v, k) => v + c.base.normal[k] * s);
  const cc = { kind: c.kind, label: c.label, normal: n, point: pt }, seq = ++sug.tuneSeq;
  const r = await sugCall(part, { mode: 'one', c: cc });
  if (seq !== sug.tuneSeq || sug.list[sug.sel] !== c) return;
  const k = r ? r.cand : null;
  if (!k) { status(tl('So schneidet die Ebene das Modell nicht mehr. Verschiebung oder Neigung zurücknehmen.'), 'warn'); return; }
  C.freeSuggestion(c);
  sug.list[sug.sel] = { ...k, color: c.color, base: c.base };
  sug.pinsKey = '';
  renderSuggestionList();
  updatePlanePreview();
}

export function lineLoop(points, color, offset) {
  const g = new THREE.BufferGeometry().setFromPoints(points.map((p) => new THREE.Vector3(p[0], p[1], p[2]).add(offset)));
  const l = new THREE.LineLoop(g, new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true, opacity: 0.95 }));
  l.renderOrder = 10;
  return l;
}

export function renderSuggestionPreview() {
  const part = state.parts[sug.partIdx];
  state.parts.forEach((p) => { if (p.mesh) p.mesh.visible = !p.hidden; });
  disposePreviewMeshes();
  if (!part || !sug.list.length) return;
  const off = part.mesh.position;
  // Marked point
  if (sug.hit) {
    const s = C.bbox(part.m).size; const r = Math.max(0.8, Math.hypot(...s) / 160);
    const mk = new THREE.Mesh(new THREE.SphereGeometry(r, 16, 12), markerMat);
    mk.position.set(...sug.hit).add(off); mk.renderOrder = 11;
    previewGroup.add(mk);
  }
  // All suggestions as contour lines
  sug.list.forEach((c, i) => {
    const { loops } = sectionLoops(c);
    for (const lp of loops) previewGroup.add(lineLoop(lp, c.color, off));
  });
  // Selected suggestion: separated piece coloured, rest dimmed, cut face as a disc
  const c = sug.list[sug.sel];
  part.mesh.visible = false;
  const restMesh = new THREE.Mesh(sugGeom(c.split.rest), new THREE.MeshStandardMaterial({ color: part.color, flatShading: true, roughness: 0.7, transparent: true, opacity: 0.55, side: THREE.DoubleSide }));
  const brMesh = new THREE.Mesh(sugGeom(c.split.branch), new THREE.MeshStandardMaterial({ color: c.color, flatShading: true, roughness: 0.5, emissive: new THREE.Color(c.color).multiplyScalar(0.25), side: THREE.DoubleSide }));
  const k = Number($('explode').value) / Number($('explode').max);
  const sh = new THREE.Vector3(...c.normal).multiplyScalar(c.split.branchSide * (8 + 40 * k));
  restMesh.position.copy(off); brMesh.position.copy(off).add(sh);
  const ownCs = !c.split.section.cs;
  const secX = ownCs ? { ...c.split.section, cs: W.CrossSection.ofPolygons(c.split.section.polys) } : c.split.section;
  const geo = C.sectionGeometry(secX);
  if (ownCs) secX.cs.delete();
  const disk = new THREE.Mesh(geomFromManifold(geo.disk), new THREE.MeshBasicMaterial({ color: c.color, transparent: true, opacity: 0.45, side: THREE.DoubleSide, depthWrite: false }));
  geo.disk.delete();
  disk.position.copy(off);
  previewGroup.add(restMesh, brMesh, disk);
  sug.meshes = [restMesh, brMesh, disk];
  // connectors are placed after the cut with the connector tool
  sug.pins = []; $('sugPins').textContent = '';
}
function sectionLoops(c) {
  const b = c.split.section.basis, o = c.split.section.origin;
  return { loops: c.split.section.polys.map((poly) => poly.map(([u, v]) => [0, 1, 2].map((k) => b.u[k] * u + b.v[k] * v + o[k]))) };
}

// Wire up event handlers and initial state; called once from app.js
export function setupSuggest() {
  ['tuneShift', 'tuneA', 'tuneB'].forEach((id) => ($(id).oninput = () => {
    updateTuneLabels();
    clearTimeout(tuneTimer);
    tuneTimer = setTimeout(applyTune, 120);
  }));
}
