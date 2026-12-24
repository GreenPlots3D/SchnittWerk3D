// Modelling tools: primitives, booleans, fit test, text engraving and flattening the bottom
import * as THREE from 'three';
import * as C from '../core.js';
import { $, fmt, PART_COLORS, reportError, state, status, lassoLike } from './context.js';
import { reg, topoOf } from './region-tool.js';
import { connParams, saveConnFields } from './connectors.js';
import { gcParts, snapCut, trimHistory } from './history.js';
import { previewGroup } from './scene.js';
import { breathe, fromArrays, hiArrays, maxTriSetting, meshArrays, partsFromWorker } from './mesh.js';
import { runCut } from './cut.js';
import { exportArrays } from './paint.js';
import { xfApply, xfAttach, xfFaceNormal, xfm, xfPending } from './transform.js';
import { applyExplode, buildPartMesh, frameCamera, rebuildMeshes } from './view.js';
import { cur, partNo, selectPart, setPartNo } from './parts.js';
import { updatePlanePreview } from './cut-plane.js';
import { lassoRegion, lassoUpdateSegs } from './lasso.js';
import { refreshAll, setMode, updateHint } from './modes.js';
import { workerCall } from './workers.js';
import { tl, tln } from '../i18n.js';

// ---------- Primitives and booleans ----------
// Primitives are created in the worker (the geometry library lives only there) and become a separate part. Union
// and subtract also run in the worker, on the original and on the working mesh.
async function addPrimitive() {
  if (state.working || !state.parts.length) return;
  const shape = $('primShape').value, size = Math.max(0.5, Number($('primSize').value) || 20);
  const ref = cur(), b = C.bbox(ref.m);
  const at = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, b.max[2]];
  try {
    const r = await workerCall({ job: 'prim', shape, size, at });
    state.history.push(snapCut(tl('Grundkörper'))); state.redo = []; trimHistory();
    const label = { cube: tl('Quader'), cyl: tl('Zylinder'), sphere: tl('Kugel'), cone: tl('Kegel') }[shape] || tl('Körper');
    const part = { m: fromArrays(r.mesh), hi: null, paint: null, name: `${label} ${setPartNo(partNo + 1)}`, color: PART_COLORS[state.nextColor++ % PART_COLORS.length], mesh: null, conn: false, _disp: r.disp || null };
    state.parts.push(part); state.selected = state.parts.length - 1;
    rebuildMeshes(); refreshAll();
    if (state.mode !== 'xform') setMode('xform'); else xfAttach(state.selected);
    $('xfMove').click();
    status(tl('{label} ({size} mm) hinzugefügt, oben auf {name}. Mit dem Anfasser hinschieben, „übernehmen“, dann links „Vereinen“ oder „Abziehen“.', { label, size: fmt(size, 0), name: ref.name }), 'ok');
  } catch (e) { reportError(e); }
}
export function boolFill() {
  const sel = $('boolOther'); if (!sel) return;
  const keep = sel.value;
  sel.textContent = '';
  state.parts.forEach((p, i) => { if (i === state.selected) return; const o = document.createElement('option'); o.value = i; o.textContent = p.name; sel.append(o); });
  if ([...sel.options].some((o) => o.value === keep)) sel.value = keep;
  else if (sel.options.length) sel.value = sel.options[sel.options.length - 1].value; // usually the most recently added primitive
  const a = cur(); $('boolA').textContent = a ? a.name : '–';
  $('boolUnion').disabled = $('boolSub').disabled = !sel.options.length || state.working;
}
async function boolApply(op) {
  if (state.working) return;
  if (xfPending()) { const idx = xfm.idx, q = xfm.q.clone(), t = xfm.t.clone(); xfm.q.identity(); xfm.t.set(0, 0, 0); applyExplode(); await xfApply(idx, q, t); }
  const ai = state.selected, bi = Number($('boolOther').value), A = state.parts[ai], B = state.parts[bi];
  if (!A || !B || ai === bi) return;
  const keep = $('boolKeep').checked, t0 = performance.now();
  state.working = true; document.body.classList.add('is-busy', 'working');
  status(op === 'union' ? tl('Vereine {a} mit {b} …', { a: A.name, b: B.name }) : tl('Ziehe {b} von {a} ab …', { a: A.name, b: B.name }), 'busy');
  try {
    const a = exportArrays(A), b = exportArrays(B);
    const r = await workerCall({ job: 'bool', op, a: { pos: a.pos, tri: a.tri }, b: { pos: b.pos, tri: b.tri }, aLo: A.hi ? meshArrays(A.m) : null, bLo: B.hi ? meshArrays(B.m) : null, paint: A.paint || null, maxTri: maxTriSetting() });
    const [np] = await partsFromWorker(r.parts, null);
    state.history.push(snapCut(op === 'union' ? tl('Vereinen') : tl('Abziehen'))); state.redo = []; trimHistory();
    // On union the result keeps the name and colour of the larger part (usually the model, not the primitive)
    const bv = (x) => { const q = C.bbox(x.m).size; return q[0] * q[1] * q[2]; };
    const main = op === 'union' && bv(B) > bv(A) ? B : A;
    const part = { ...np, name: main.name, color: main.color, mesh: null, conn: !!(A.conn || B.conn), userOff: main.userOff || null, plateOff: main.plateOff || null, rotQ: main.rotQ || null };
    state.parts[ai] = part;
    if (!keep) state.parts.splice(bi, 1);
    state.selected = state.parts.indexOf(part);
    buildPartMesh(part); await breathe();
    rebuildMeshes(); refreshAll();
    const secs = (performance.now() - t0) / 1000;
    const v = { a: A.name, b: B.name, s: secs < 10 ? fmt(secs, 1) : Math.round(secs) };
    status((op === 'union' ? tl('{a} und {b} vereint ({s} s).', v) : tl('{b} von {a} abgezogen ({s} s).', v)) + (r.info.touch === false ? ' ' + tl('Achtung: Die beiden Teile berühren sich nicht, es hat sich nichts verbunden.') : ''), r.info.touch === false ? 'warn' : 'ok');
  } catch (e) { reportError(e); }
  finally { state.working = false; document.body.classList.remove('is-busy', 'working'); gcParts(); }
  if (state.mode === 'xform') xfAttach(state.selected);
}
// Fit-test print: with the current settings, placed next to the model
async function addFitTest() {
  if (state.working) return;
  saveConnFields();
  const P = (m) => connParams[m];
  const spec = { wall: Number($('connWall').value) || 1.2, step: 0.1, plugR: 5, types: [
    // tapered block with the stub clearance (cut kind "Gerade" with a stub)
    { mode: 'plug', tol: Number($('plugTol').value), height: 8, taper: Math.max(2, Number($('cutAngle').value) || 0), key: false },
    ...['peg', 'dowel', 'ball', 'swivel'].map((m) => ({ mode: m, radius: P(m).dia / 2, length: P(m).len, tol: P(m).tol, key: $('connKey').checked && (m === 'peg' || m === 'dowel') })) ] };
  let at = [0, 0, 0];
  if (state.parts.length) { let x1 = -Infinity, y0 = Infinity; for (const p of state.parts) { const b = C.bbox(p.m); x1 = Math.max(x1, b.max[0]); y0 = Math.min(y0, b.min[1]); } at = [x1 + 20, y0, 0]; }
  try {
    const r = await workerCall({ job: 'fitTest', spec, at });
    state.history.push(snapCut(tl('Passungs-Test'))); state.redo = []; trimHistory();
    const sideName = (mode, side) => side === 'Dübel' ? tl('Dübel') : mode === 'dowel' ? (side === 'A' ? tl('Seite 1') : tl('Seite 2')) : side === 'A' ? tl('Zapfenseite') : tl('Lochseite');
    const NAMES = { plug: tl('Stummel'), peg: tl('Zapfen'), dowel: tl('Dübel'), ball: tl('Kugelgelenk'), swivel: tl('Drehzapfen') };
    for (const q of r.parts) {
      state.parts.push({ m: fromArrays(q.mesh), hi: null, paint: null, name: tl('Test {what} {side}', { what: NAMES[q.mode], side: sideName(q.mode, q.side) }), color: PART_COLORS[state.nextColor++ % PART_COLORS.length], mesh: null, conn: false, _disp: q.disp || null });
    }
    state.selected = state.parts.length - 1;
    rebuildMeshes(); refreshAll(); frameCamera();
    const bad = r.parts.filter((q) => !q.ok).length;
    status(tl('Passungs-Test erzeugt ({n} Teile, {s} s). Je Art drei Paare mit Toleranz −0,1 / eingestellt / +0,1 mm, vorn eingeprägt. Die Lochseite liegt umgedreht, so druckt sie ohne Stützen. Den Wert des am besten passenden Paars trägst du danach unter Einstellungen (Zahnrad oben) beim Material ein.', { n: r.parts.length, s: fmt(r.ms / 1000, 1) }) + (bad ? ' ' + tln(bad, 'Achtung: 1 Teil ist nicht sauber geschlossen.', 'Achtung: {n} Teile sind nicht sauber geschlossen.') : '') + (r.notes.length ? ' ' + r.notes.join(' ') : ''), bad ? 'warn' : 'ok');
  } catch (e) { reportError(e); }
}
// ---------- Text and engraving ----------
// A click sets the position (point and mean surface direction). The worker builds the text from the font
// outlines (cleanly closed); then it is subtracted (engraved), added (embossed) or made a separate part.
export const txt0 = { at: null, idx: -1, mesh: null, key: '', seq: 0, timer: 0 };
function textOpts() {
  return { text: $('textStr').value, size: Math.max(1, Number($('textSize').value) || 10), depth: Math.max(0.2, Number($('textDepth').value) || 1), rot: Number($('textRot').value) || 0, mode: document.querySelector('input[name=textMode]:checked').value };
}
export function textClick(idx, hit) {
  const p = state.parts[idx]; if (!p) return;
  if (idx !== state.selected || !state.picked) { selectPart(idx); }
  const obj = hit.object; obj.updateMatrixWorld();
  const off = new THREE.Vector3().setFromMatrixPosition(obj.matrixWorld);
  const P = hit.point.clone().sub(off);
  const n = xfFaceNormal(p, P, hit.face.normal.clone());
  txt0.at = { P: P.toArray(), n: n.toArray() }; txt0.idx = idx;
  textPreview(); updateHint();
}
function textPreview() {
  clearTimeout(txt0.timer);
  txt0.timer = setTimeout(async () => {
    if (!txt0.at || state.mode !== 'text') return;
    const o = textOpts(); if (!o.text.trim()) { txt0.mesh = null; updatePlanePreview(); $('textInfo').textContent = tl('Bitte einen Text eingeben.'); return; }
    const seq = ++txt0.seq;
    try {
      const r = await workerCall({ job: 'text', ...o, at: txt0.at });
      if (seq !== txt0.seq) return;
      txt0.mesh = r.mesh; txt0.w = r.w; txt0.h = r.h;
      $('textInfo').textContent = (r.missing ? tl('Schrift {w} × {h} mm. Nicht in der Schrift enthalten und weggelassen: {chars}.', { w: fmt(r.w, 1), h: fmt(r.h, 1), chars: r.missing }) : tl('Schrift {w} × {h} mm.', { w: fmt(r.w, 1), h: fmt(r.h, 1) }));
      $('textApply').disabled = false;
      updatePlanePreview();
    } catch (e) { reportError(e); }
  }, 120);
}
export function renderTextPreview() {
  const p = state.parts[txt0.idx];
  if (!txt0.mesh || !p || !p.mesh) return;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(txt0.mesh.pos, 3)); g.setIndex(new THREE.BufferAttribute(txt0.mesh.tri, 1)); g.computeVertexNormals();
  const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0xff8a3d, emissive: 0x5a2200, transparent: true, opacity: 0.85, roughness: 0.5 }));
  m.position.copy(p.mesh.position); m.renderOrder = 12; previewGroup.add(m);
}
async function textApply() {
  if (state.working || !txt0.mesh) return;
  const o = textOpts(), idx = txt0.idx, A = state.parts[idx]; if (!A) return;
  const t0 = performance.now();
  if (o.mode === 'part') {
    state.history.push(snapCut(tl('Text als Teil'))); state.redo = []; trimHistory();
    const part = { m: fromArrays({ pos: Float32Array.from(txt0.mesh.pos), tri: Uint32Array.from(txt0.mesh.tri) }), hi: null, paint: null, name: tl('Text „{text}“', { text: o.text.slice(0, 12) }), color: PART_COLORS[state.nextColor++ % PART_COLORS.length], mesh: null, conn: false };
    state.parts.push(part); txt0.mesh = null; txt0.at = null;
    rebuildMeshes(); refreshAll(); updatePlanePreview();
    status(tl('Text als eigenes Teil angelegt ({name}). Er sitzt auf der Oberfläche und lässt sich z. B. in einer anderen Farbe drucken.', { name: part.name }), 'ok');
    return;
  }
  state.working = true; document.body.classList.add('is-busy', 'working');
  status(o.mode === 'engrave' ? tl('Präge den Text ein …') : tl('Setze den Text auf …'), 'busy');
  try {
    const a = exportArrays(A);
    const r = await workerCall({ job: 'bool', op: o.mode === 'engrave' ? 'sub' : 'union', a: { pos: a.pos, tri: a.tri }, b: { pos: Float32Array.from(txt0.mesh.pos), tri: Uint32Array.from(txt0.mesh.tri) }, aLo: A.hi ? meshArrays(A.m) : null, bLo: null, paint: A.paint || null, maxTri: maxTriSetting() });
    const [np] = await partsFromWorker(r.parts, null);
    state.history.push(snapCut(o.mode === 'engrave' ? tl('Text einprägen') : tl('Text aufsetzen'))); state.redo = []; trimHistory();
    const part = { ...np, name: A.name, color: A.color, mesh: null, conn: A.conn, userOff: A.userOff || null, plateOff: A.plateOff || null, rotQ: A.rotQ || null };
    state.parts[idx] = part; state.selected = idx; txt0.mesh = null; txt0.at = null;
    buildPartMesh(part); await breathe();
    rebuildMeshes(); refreshAll(); updatePlanePreview();
    const secs = (performance.now() - t0) / 1000;
    const v = { d: fmt(o.depth, 1), s: secs < 10 ? fmt(secs, 1) : Math.round(secs) };
    status((o.mode === 'engrave' ? tl('Text {d} mm tief eingeprägt ({s} s).', v) : tl('Text {d} mm erhaben aufgesetzt ({s} s).', v)) + (o.mode === 'engrave' && o.size < 5 ? ' ' + tl('Unter 5 mm Schrifthöhe wird vertiefte Schrift im Druck oft unleserlich.') : ''), 'ok');
  } catch (e) { reportError(e); }
  finally { state.working = false; document.body.classList.remove('is-busy', 'working'); gcParts(); updateHint(); }
}
// ---------- Flatten bottom ----------
// Horizontal cut just above the lowest point; the piece below is discarded. Measured on the original so the
// height is exact even with millions of triangles. Runs in the worker like any cut.
function lowestZ(p) {
  const a = hiArrays(p);
  if (!a) return C.bbox(p.m).min[2];
  if (p.hi.minZ != null) return p.hi.minZ;
  let z = Infinity; const pos = a.pos; for (let i = 2; i < pos.length; i += 3) if (pos[i] < z) z = pos[i];
  return (p.hi.minZ = z);
}
// Area of the cut at height z on the working mesh, for display only: the surface below z, projected from above
// and counted with sign, gives exactly the cut area (closed mesh).
function sectionArea(m, z) {
  const { pos, tri } = m.pos ? m : meshArrays(m); let A = 0;
  const poly = (P) => { let s2 = 0; for (let i = 0; i < P.length; i++) { const p = P[i], q = P[(i + 1) % P.length]; s2 += p[0] * q[1] - q[0] * p[1]; } return s2; };
  for (let t = 0; t < tri.length; t += 3) {
    const a = tri[t] * 3, b = tri[t + 1] * 3, c = tri[t + 2] * 3;
    const za = pos[a + 2], zb = pos[b + 2], zc = pos[c + 2];
    if (za >= z && zb >= z && zc >= z) continue;
    if (za < z && zb < z && zc < z) { A += (pos[b] - pos[a]) * (pos[c + 1] - pos[a + 1]) - (pos[c] - pos[a]) * (pos[b + 1] - pos[a + 1]); continue; }
    const V = [a, b, c], out = [];
    for (let k = 0; k < 3; k++) {
      const u = V[k], w = V[(k + 1) % 3], zu = pos[u + 2] - z, zw = pos[w + 2] - z;
      if (zu < 0) out.push([pos[u], pos[u + 1]]);
      if ((zu < 0) !== (zw < 0)) { const r = zu / (zu - zw); out.push([pos[u] + (pos[w] - pos[u]) * r, pos[u + 1] + (pos[w + 1] - pos[u + 1]) * r]); }
    }
    if (out.length >= 3) A += poly(out);
  }
  return Math.abs(A) / 2;
}
function flatPreview() {
  const p = cur(); if (!p) return;
  const h = Math.max(0.05, Number($('flatH').value) || 1), z0 = lowestZ(p);
  document.querySelector('input[name=axis][value=z]').checked = true;
  $('tiltA').value = 0; $('tiltB').value = 0; $('tiltAVal').textContent = '0°'; $('tiltBVal').textContent = '0°';
  state.flat = { part: p, off: z0 + h, h };
  const A = sectionArea(p.m, z0 + h);
  $('flatInfo').textContent = A > 0 ? tl('Auflagefläche danach etwa {a} cm².', { a: fmt(A / 100, 1) }) + (A < 100 ? ' ' + tl('Das ist wenig, eventuell etwas mehr abschneiden oder später einen Rand (Brim) im Slicer nehmen.') : '') : tl('In dieser Höhe liegt nichts vom Teil.');
  $('flatInfo').classList.toggle('warn', A < 100);
  updatePlanePreview();
}

// Wire up event handlers and initial state; called once from app.js
export function setupModeling() {
  $('primAdd').onclick = addPrimitive;
  $('fitTestBtn').onclick = addFitTest;
  // Lasso without snapping: the line follows the drawing instead of the creases
  $('lassoFree').onchange = () => {
    const part = state.parts[reg.partIdx];
    if (part && lassoLike(reg.tool) && reg.lasso.pts.length > 1) { lassoUpdateSegs(topoOf(part)); if (reg.lasso.closed) lassoRegion(part); else updatePlanePreview(); }
    status($('lassoFree').checked ? tl('Lasso rastet nicht mehr ein: die Linie verläuft auf kürzestem Weg über die Oberfläche zwischen deinen Punkten. Mehr Punkte = genauer.') : tl('Lasso rastet wieder in die Kehlen ein.'), 'info');
  };
  $('boolUnion').onclick = () => boolApply('union');
  $('boolSub').onclick = () => boolApply('sub');
  ['textStr', 'textSize', 'textDepth', 'textRot'].forEach((id) => ($(id).oninput = () => { if (id === 'textRot') $('textRotVal').textContent = $(id).value + '°'; textPreview(); }));
  document.querySelectorAll('input[name=textMode]').forEach((r) => (r.onchange = () => { $('textDepthLbl').textContent = r.value === 'engrave' ? tl('Tiefe (mm)') : tl('Höhe (mm)'); textPreview(); }));
  $('textApply').onclick = textApply;
  $('flatH').oninput = flatPreview;
  $('flatH').onfocus = flatPreview;
  $('flatBtn').onclick = () => {
    if (state.working || !cur()) return;
    if (state.mode === 'xform' && xfPending()) { status(tl('Erst die Drehung übernehmen oder verwerfen, dann abflachen.'), 'warn'); return; }
    flatPreview();
    const idx = state.selected, h = state.flat.h, off = state.flat.off, name = cur().name, color = cur().color;
    runCut({
      idx, msgBusy: tl('Flache Unterseite …'), noExplode: true,
      job: { kind: 'plane', normal: [0, 0, 1], offset: off, view: state.view, pts: [], closed: false, gap: 0 },
      after: (np) => {
        // Discard everything below the cut height
        const low = np.filter((x) => x.m.boundingBox().max[2] <= off + 1e-3);
        if (low.length === np.length) return;
        for (const x of low) { const i = state.parts.indexOf(x); if (i >= 0) state.parts.splice(i, 1); np.splice(np.indexOf(x), 1); }
        if (np.length === 1) { np[0].name = name; np[0].color = color; }
        state.selected = Math.min(idx, state.parts.length - 1); state.flat = null; $('planePos').value = 0; $('flatInfo').textContent = '';
      },
      msgDone: (secs) => tl('Unterseite um {h} mm abgeflacht ({s} s). Das Teil steht jetzt auf einer ebenen Fläche.', { h: fmt(h, 1), s: secs < 10 ? fmt(secs, 1) : Math.round(secs) }),
      conn: null, thenJoint: false,
    });
  };
}
