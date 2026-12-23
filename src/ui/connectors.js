// Connector settings: types, parameters, automatic sizing and manual placement
import * as THREE from 'three';
import * as R from '../region.js';
import { screwDims } from '../core.js';
import { $, fmt, state, status } from './context.js';
import { reg } from './region-tool.js';
import { joint, JOINT_TYPES, jointConn, jointSuggest, renderJointPanel } from './joint-tool.js';
import { connSnapshot, pushConnEdit, pushEdit, updateUndoButtons } from './history.js';
import { camera, previewGroup, renderer } from './scene.js';
import { ray } from './pointer.js';
import { cur } from './parts.js';
import { planeNormal, planeOffset, planePinCache, updatePlanePreview } from './cut-plane.js';
import { capPins, pinFits, renderRegionPanel } from './region-preview.js';
import { matLineUpdate } from './materials.js';
import { uiPanel } from './layout.js';
import { tl } from '../i18n.js';
import { rc, recutChanged } from './recut.js';

export const isPegLike = (m) => m === 'peg' || m === 'square' || m === 'ball' || m === 'swivel';
// connectors that differ between the two parts, so the user can choose which part gets which side
export const isSided = (m) => isPegLike(m) || m === 'screw';
export let connState = null; // connector settings after the last change (state before the next one)
export let placing = false; // connector placement mode active
// ---------- Place connectors manually ----------
// One list of user-set points per cut face. Matched via the centre of the face, so the points survive when the
// selection is recomputed (and also fit the full-resolution original).
export function manualFor(cap) {
  if (!cap) return null;
  let best = null, bd = Infinity;
  for (const e of reg.manual) { const d = Math.hypot(e.center[0] - cap.center[0], e.center[1] - cap.center[1], e.center[2] - cap.center[2]); if (d < bd) { bd = d; best = e; } }
  return best && bd < Math.max(5, Math.sqrt(cap.area || 0) * 0.3) ? best : null;
}
export function capConn(ty, cap) {
  const co = connOpts(ty), m = manualFor(cap);
  return m ? { ...co, count: m.pts.length, pins: m.pts } : co;
}
function planeKey() { return planeNormal().map((x) => x.toFixed(4)).join(',') + '|' + state.selected; }
export function planeManual() { return !!(state.mode === 'plane' && state.planePins && state.planePins.key === planeKey()); }
export function setPlacing(on, redraw = true) {
  placing = on;
  $('connPlace').setAttribute('aria-pressed', String(on));
  $('connPlace').textContent = on ? tl('Fertig') : tl('Selbst platzieren');
  document.body.classList.toggle('placing', on);
  if (redraw && state.parts.length) updatePlanePreview();
  if (on) status(tl('Verbinder platzieren: Klick auf die Schnittfläche setzt einen, Klick auf einen vorhandenen entfernt ihn. Rote Stäbe haben zu wenig Wand.'), 'info');
}
export function updatePlaceBox() {
  // Manual placement before the cut has been removed: connectors are now placed after the cut with the connector
  // tool on the real cut face. Points already placed remain in effect.
  const ok = false;
  $('connPlaceBox').hidden = !ok;
  if (!ok && placing) setPlacing(false);
  const manual = state.mode === 'plane' ? planeManual() : reg.manual.length > 0;
  $('connAuto').disabled = !manual;
}
// Click in placement mode: aim at the cut face (preview)
export function placeClick(e) {
  const r = renderer.domElement.getBoundingClientRect();
  ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
  const targets = previewGroup.children.filter((o) => o.userData.capIdx !== undefined || o.userData.planeMesh);
  const hit = ray.intersectObjects(targets, false)[0];
  if (!hit) { status(tl('Bitte direkt auf die Schnittfläche klicken (grün beim Zauberstab, rot bei der Ebene).'), 'info'); return; }
  const part = state.mode === 'plane' ? cur() : state.parts[reg.partIdx];
  const P = hit.point.clone().sub(part.mesh.position).toArray();
  let list, co;
  if (hit.object.userData.planeMesh) {
    if (!planeManual()) { pushEdit(tl('Verbinder platzieren')); state.planePins = { key: planeKey(), pts: [] }; }
    list = state.planePins.pts; co = connOpts();
  } else {
    const i = hit.object.userData.capIdx, cap = reg.plan.caps[i], ty = capTypeAt(i);
    if (!CONN_TYPES.includes(ty)) { status(tl('Für Trennlinie {i} ist kein Verbinder gewählt.', { i: i + 1 }), 'info'); return; }
    let m = manualFor(cap); if (!m) { m = { center: cap.center.slice(), pts: [] }; reg.manual.push(m); }
    list = m.pts; co = connOpts(ty);
  }
  const near = list.findIndex((q) => Math.hypot(q[0] - P[0], q[1] - P[1], q[2] - P[2]) < (co.radius + co.tol) * 1.6);
  pushEdit(near >= 0 ? tl('Verbinder entfernen') : tl('Verbinder setzen'));
  if (near >= 0) list.splice(near, 1);
  else {
    const close = list.find((q) => Math.hypot(q[0] - P[0], q[1] - P[1], q[2] - P[2]) < 2 * (co.radius + co.tol) + 0.8);
    if (close) { state.history.pop(); updateUndoButtons(); status(tl('Zu nah an einem anderen Verbinder.'), 'warn'); return; }
    list.push(P);
  }
  for (const c of reg.plan ? reg.plan.caps : []) c.pinCache = {};
  updatePlaceBox(); renderRegionPanel(); updatePlanePreview();
  if (near < 0) {
    // Feedback on the new position
    let msg = tl('Verbinder gesetzt.'), kind = 'ok';
    if (!hit.object.userData.planeMesh) {
      const i = hit.object.userData.capIdx, pin = R.capPinAt(reg.plan, reg.plan.caps[i], P, co);
      if (!pinFits(part, pin, co)) { msg = tl('Hier ist zu wenig Wand um den Verbinder (rot). Etwas weiter nach innen setzen.'); kind = 'warn'; }
      else if (pin.flat > 0.8) { msg = tl('Verbinder gesetzt, aber die Fläche ist hier {d} mm uneben.', { d: fmt(pin.flat, 1) }) + ' ' + (co.mode === 'magnet' ? tl('Ein Magnet sitzt dann schräg, besser eine ebenere Stelle wählen.') : tl('Das Loch wird tiefer angelegt.')); kind = 'warn'; }
    } else {
      const n = planeNormal(), off = planeOffset();
      const pin = { p: P.map((x, k) => x - n[k] * (P[0] * n[0] + P[1] * n[1] + P[2] * n[2] - off)), axis: n };
      if (!pinFits(part, pin, co)) { msg = tl('Hier ist zu wenig Wand um den Verbinder (rot). Etwas weiter nach innen setzen.'); kind = 'warn'; }
    }
    status(msg, kind);
  } else status(tl('Verbinder entfernt.'), 'info');
}
// ---------- Connector options ----------
// Remember dimensions per connector type separately, so e.g. dowels and magnets on different lines keep their
// own dimensions
export const CONN_TYPES = ['dowel', 'peg', 'square', 'magnet', 'ball', 'swivel', 'screw'];
export const connParams = {
  dowel: { count: 1, dia: 5, len: 12, tol: 0.15, lenLabel: tl('Dübellänge (mm)'), name: tl('Dübel') },
  peg: { count: 1, dia: 6, len: 12, tol: 0.2, lenLabel: tl('Zapfenlänge (mm)'), name: tl('Zapfen') },
  // rectangular pin: dia = length of the long side, wid = width, len = how far it sticks out, ang = side wall slope
  square: { count: 1, dia: 10, wid: 6, len: 6, ang: 3, tol: 0.2, lenLabel: tl('Tiefe (mm)'), name: tl('Vierkant-Zapfen') },
  magnet: { count: 1, dia: 6, len: 3, tol: 0.1, lenLabel: tl('Magnethöhe (mm)'), name: tl('Magnete') },
  ball: { count: 1, dia: 10, len: 8, tol: 0.25, lenLabel: tl('Hals bis Kugelmitte (mm)'), name: tl('Kugelgelenk') },
  swivel: { count: 1, dia: 6, len: 10, tol: 0.2, lenLabel: tl('Zapfenlänge (mm)'), name: tl('Drehzapfen') },
  // dia = thread size (M3/M4/M5), len = material between screw head and cut face
  screw: { count: 1, dia: 3, len: 6, tol: 0.2, kind: 'nut', lenLabel: tl('Kopf bis Schnittfläche (mm)'), name: tl('Schrauben') },
};
// Take over stored dimensions (project file, undo step, built connector) but keep the labels of the running
// language: files saved in another language carry their own names.
export function assignConnParams(k, v) {
  const p = connParams[k];
  if (!p || !v || typeof v !== 'object') return;
  // Only known dimensions of the same type are taken over, so a manipulated file cannot add properties
  for (const key of Object.keys(p)) {
    if (key === 'name' || key === 'lenLabel' || !Object.hasOwn(v, key) || typeof v[key] !== typeof p[key]) continue;
    if (typeof p[key] === 'number' && !Number.isFinite(v[key])) continue;
    p[key] = v[key];
  }
}
export let shownConn = 'dowel';
export function saveConnFields() {
  const p = connParams[shownConn]; if (!p) return;
  const screw = shownConn === 'screw', sq = shownConn === 'square';
  Object.assign(p, { count: Number($('connCount').value), dia: Number(screw ? $('connScrewM').value : sq ? $('connRectL').value : $('connDia').value), len: Number($('connLen').value), tol: Number($('connTol').value) });
  if (screw) p.kind = $('connScrewKind').value;
  if (sq) Object.assign(p, { wid: Number($('connRectW').value), ang: Number($('connRectA').value) });
}
export function showConnFields(m) {
  const p = connParams[m]; if (!p) return; shownConn = m;
  const screw = m === 'screw', sq = m === 'square';
  if ($('connKeyRow')) $('connKeyRow').hidden = !(m === 'peg' || m === 'dowel');
  $('connDiaRow').hidden = screw || sq; $('connScrewRow').hidden = !screw; $('connScrewKindRow').hidden = !screw;
  $('connRectRow').hidden = !sq; $('connRectARow').hidden = !sq;
  if (sq) { $('connRectL').value = p.dia; $('connRectW').value = p.wid; $('connRectA').value = p.ang; }
  $('connCount').value = p.count; $('connDia').value = p.dia; $('connLen').value = p.len; $('connTol').value = p.tol; $('connLenLabel').textContent = p.lenLabel;
  if (screw) { $('connScrewM').value = String(p.dia); $('connScrewKind').value = p.kind; }
  connAutoUi(m); screwInfo();
}
// Shopping list for the current screw settings (the actual screw length per spot is reported after applying)
export function screwInfo() {
  const el = $('connScrewInfo'); if (!el) return;
  const co = shownConn === 'screw' ? connOpts('screw') : null;
  el.hidden = !co; if (!co) return;
  const D = screwDims(co);
  el.textContent = (D.kind === 'insert'
      ? tl('Je Stelle: Zylinderkopfschraube M{d} × {len} (ISO 4762), Gewindeeinsatz M{d} (Loch Ø {id} × {il} mm).', { d: D.d, len: D.len, id: fmt(D.s.insD, 1), il: fmt(D.s.insL + 1, 1) })
      : tl('Je Stelle: Zylinderkopfschraube M{d} × {len} (ISO 4762), Mutter M{d} (ISO 4032, Schlüsselweite {f} mm).', { d: D.d, len: D.len, f: fmt(D.s.nutF, 1) }))
      + ' ' + tl('Ist das Kopfteil dünner, sitzt der Kopf außen auf und die Schraube wird kürzer.');
}
// "Automatic size" (dowels and pins): the diameter and length fields are locked, and below them the size
// resulting at the current cut face is shown.
export function connAutoUi(m = shownConn) {
  const can = m === 'peg' || m === 'dowel', on = can && $('connAutoSize').checked;
  $('connAutoRow').hidden = !can;
  $('connDia').disabled = on; $('connLen').disabled = on;
  let txt = '';
  if (on) {
    if (state.mode === 'joint' && joint.cap) { const co = jointConn(); if (co && co.autoFrom) txt = tl('An dieser Schnittfläche: Ø{d} × {l} mm (größter Innenkreis Ø{c} mm).', { d: fmt(co.radius * 2), l: fmt(co.length, 0), c: fmt(co.autoFrom * 2, 0) }); }
    else txt = tl('Durchmesser und Länge werden je Schnittfläche aus ihrer Breite bestimmt (Ø 3–10 mm). Die eingetragenen Werte gelten wieder, wenn der Haken aus ist.');
  }
  $('connAutoInfo').textContent = txt; $('connAutoInfo').hidden = !txt;
}
// Connector type chosen in the connector tool
export function effectiveConn() { const m = $('connMode').value; return CONN_TYPES.includes(m) ? m : 'magnet'; }
export function connOpts(mode = effectiveConn()) {
  if (!CONN_TYPES.includes(mode)) return null;
  if (mode === shownConn) saveConnFields();
  const p = connParams[mode];
  if (mode === 'screw') {
    const base = { mode, count: p.count, tol: p.tol, wall: Number($('connWall').value), depthExtra: 0.5, screw: { m: p.dia, kind: p.kind, clamp: p.len } };
    const D = screwDims(base);
    // radius/length describe the largest feature in the receiving part, for spacing and the coarse wall check
    return { ...base, radius: D.rMax - p.tol, length: D.depthB, minSpacing: 2 * D.rMax + 2, key: false, autoSize: false };
  }
  if (mode === 'square') {
    // hx/hy: half sizes of the base (long side along the cut face), length: twice the height (the pin sticks out
    // length/2, as round pins). radius = half the short side, for the distance from the edge when placing; the
    // exact checks use the rectangle.
    const L = Math.max(1, p.dia), Wd = Math.max(1, p.wid), hx = Math.max(L, Wd) / 2, hy = Math.min(L, Wd) / 2;
    return { mode, count: p.count, hx, hy, taper: Math.max(0, Math.min(30, p.ang || 0)), radius: hy, length: 2 * Math.max(0.5, p.len), tol: p.tol, wall: Number($('connWall').value), depthExtra: 0.5, minSpacing: 2 * Math.hypot(hx, hy) + 1, key: false, autoSize: false };
  }
  return { mode, count: p.count, radius: p.dia / 2, length: p.len, tol: p.tol, wall: Number($('connWall').value), depthExtra: 0.5, minSpacing: p.dia * 2, key: $('connKey').checked && (mode === 'peg' || mode === 'dowel'), autoSize: $('connAutoSize').checked && (mode === 'peg' || mode === 'dowel') };
}
// Line type for new separation lines: the cut kind of the selection tools ("insert" or a flat cut face)
export function defaultCapType() { return $('cutFace').value === 'insert' ? 'insert' : 'flat'; }
// Cut type of a line: with a single line always the chosen cut kind (there is no per-line choice to correct an
// old entry), with several lines the per-line choice
export function capTypeAt(i) { return ((reg.plan && reg.plan.caps.length > 1) && reg.capTypes[i]) || defaultCapType(); }
const CONN_HINTS = {
  dowel: tl('Löcher in beiden Teilen, dazu separat gedruckte Dübel (liegend drucken, das ist am stabilsten). Alternativ Holzdübel oder Filamentstücke (1,75 mm) verwenden.'),
  peg: tl('Der Zapfen sitzt fest an einem Teil, das andere bekommt das passende Loch. Spart Einzelteile, bricht aber eher ab, wenn der Zapfen quer zur Druckrichtung steht.'),
  square: tl('Rechteckiger Zapfen fest an einem Teil, das andere bekommt die passende Tasche. Verdreht sich nicht und passt mit länglicher Form auch auf schmale Flächen; die lange Seite richtet sich nach der Schnittfläche aus. Winkel = Schräge der Seitenwände, ab etwa 2° rutscht er leichter hinein.'),
  magnet: tl('Sacklöcher für Scheibenmagnete in beiden Teilen. Magnete einkleben und vorher die Polung prüfen. Maße deines Magneten eintragen.'),
  ball: tl('Kugel mit Hals fest an einem Teil, das andere bekommt die Pfanne. Die Kugel ist kreuzweise geschlitzt und schnappt ein, danach lässt sich das Gelenk drehen und etwa 15° kippen. Durchmesser = Kugel. Ideal für Arme und Köpfe von Figuren. Toleranz 0,2–0,3 mm, Kugel ab etwa 8 mm.'),
  screw: tl('Zylinderkopfschraube durch das eine Teil, der Kopf sitzt versenkt in einer Bohrung von außen. Das andere Teil hält sie mit einer Mutter, die von der Seite in eine Tasche geschoben wird, oder mit einem Einschmelz-Gewindeeinsatz (mit dem Lötkolben einsetzen). Lösbar und sehr fest, gut für große Teile und Sockel.'),
  swivel: tl('Zapfen mit Kragen fest an einem Teil, längs geschlitzt, das andere bekommt ein Loch mit Hinterschnitt. Schnappt ein und dreht sich danach frei um seine Achse, z. B. für einen drehbaren Kopf oder Arm.'),
};
// Connector panel: only used by the connector tool, placed above its tools; shows the fields of the chosen type
export function updateConnBox() {
  const box = $('connBox'), a0 = $('jointTools');
  const anchor = (uiPanel.foot && (uiPanel.foot.find((x) => x.b === a0) || {}).mark) || a0;
  if (box.nextElementSibling !== anchor) anchor.parentNode.insertBefore(box, anchor);
  // projects and undo steps from older versions may hold a type that no longer exists here
  if (!CONN_TYPES.includes($('connMode').value)) $('connMode').value = 'magnet';
  const ct = $('connMode').value;
  if (ct !== shownConn) { saveConnFields(); showConnFields(ct); }
  $('connHint').textContent = CONN_HINTS[ct];
  try { matLineUpdate(); } catch { /* not ready yet at start-up */ }
}
// Typing and arrow keys fire both "input" and "change". Identical values are not recomputed, the preview uses
// the fast ray check first, and the exact check runs once when input pauses.
let lastConnKey = '', lastConnAt = 0;
export function connChanged(dedup = false) {
  // dedup: skip "change" after "input" with the same values (already computed just before)
  const key = JSON.stringify(connSnapshot()) + '|' + state.mode + '|' + joint.a + '|' + joint.b + '|' + state.history.length;
  if (dedup && key === lastConnKey && performance.now() - lastConnAt < 10000) return;
  lastConnKey = key; lastConnAt = performance.now();
  updatePlaceBox(); screwInfo();
  connState = connSnapshot();
  if (state.mode === 'joint') {
    if (joint.auto && !joint.done) jointSuggest(); joint.sel = Math.min(joint.sel, joint.pins.length - 1); renderJointPanel(); updatePlanePreview(); return; }
  if (state.mode === 'region') { renderRegionPanel(); updatePlanePreview(); }
  else if (state.mode === 'pick' || state.mode === 'plane') updatePlanePreview();
}
// Changes take effect immediately (slightly debounced while typing, so the preview does not recompute on every
// digit)
let connTimer = 0;
export function setShownConn(v) { shownConn = v; return v; }
export function setConnState(v) { connState = v; return v; }

// Wire up event handlers and initial state; called once from app.js
export function setupConnectors() {
  $('connPlace').onclick = () => {
    if (placing) { setPlacing(false); status(tl('Verbinder-Lage übernommen.'), 'ok'); return; }
    // Start with the current automatic positions
    if (state.mode === 'plane') {
      if (!planeManual()) { pushEdit(tl('Verbinder platzieren')); state.planePins = { key: planeKey(), pts: planePinCache.pins.map((q) => q.p.slice()) }; }
    } else if (state.mode === 'region' && reg.plan) {
      const part = state.parts[reg.partIdx];
      const add = [];
      reg.plan.caps.forEach((cap, i) => { const ty = capTypeAt(i); if (CONN_TYPES.includes(ty) && !manualFor(cap)) add.push({ center: cap.center.slice(), pts: capPins(part, cap, connOpts(ty)).map((q) => q.p.slice()) }); });
      if (add.length) { pushEdit(tl('Verbinder platzieren')); reg.manual.push(...add); }
    }
    setPlacing(true); updatePlaceBox(); renderRegionPanel(); updatePlanePreview();
  };
  $('connAuto').onclick = () => {
    pushEdit(tl('Verbinder automatisch'));
    if (state.mode === 'plane') state.planePins = null; else reg.manual = [];
    setPlacing(false); updatePlaceBox(); renderRegionPanel(); updatePlanePreview();
    status(tl('Verbinder wieder automatisch gesetzt.'), 'info');
  };
  $('connMode').onchange = () => {
    pushEdit(tl('Verbinder-Art'));
    saveConnFields();
    showConnFields(effectiveConn());
    updateConnBox(); connChanged();
  };
  ['connCount', 'connDia', 'connRectL', 'connRectW', 'connRectA', 'connScrewM', 'connScrewKind', 'connLen', 'connTol', 'connWall', 'plugTol', 'insDepth', 'insAngle', 'insTol'].forEach((id) => {
    // Insert depth and wall angle of an editable cut re-cut it instead of being an editing step of their own
    $(id).addEventListener('input', () => { if (rc.active && (id === 'insDepth' || id === 'insAngle')) recutChanged(); else pushConnEdit(); }, true);
    $(id).addEventListener('input', () => { saveConnFields(); clearTimeout(connTimer); connTimer = setTimeout(() => connChanged(), 350); });
    $(id).addEventListener('change', () => { saveConnFields(); clearTimeout(connTimer); connChanged(true); });
  });
  // Checkboxes take effect immediately
  ['connKey', 'connAutoSize'].forEach((id) => $(id).addEventListener('change', () => { connAutoUi(); connChanged(); }));
  showConnFields('dowel');
}
