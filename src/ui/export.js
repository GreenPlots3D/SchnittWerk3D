// Export: STL files, 3MF with plates, materials and colours, download helper
import { zipSync } from 'three/addons/libs/fflate.module.js';
import * as C from '../core.js';
import { $, busy, downloads, fmt, state, status } from './context.js';
import { hiArrays, meshArrays, partSTL } from './mesh.js';
import { plateOffset } from './hand-tool.js';
import { plateGap, plateYawOf } from './view.js';
import { dowelRow, yawBox } from './parts.js';
import { getWorker, workerCall } from './workers.js';
import { tl, tln } from '../i18n.js';

export async function exportFiles(files) {
  // files: [[name, ArrayBuffer]]
  if (downloads) {
    const zipName = files.length === 1 ? files[0][0].replace(/\.stl$/, '') + '.zip' : `${state.modelName}_${tl('teile')}.zip`;
    const z = zipSync(Object.fromEntries(files.map(([n, b]) => [n, new Uint8Array(b)])), { level: 6 });
    try { await downloads.save({ filename: zipName, data: z }); status(tl('Gespeichert: {name}', { name: zipName }), 'ok'); }
    catch (e) { status(e.code === 'declined' ? tl('Speichern abgebrochen.') : tl('Speichern ist hier nicht möglich: {msg}', { msg: e.message || e.code }), e.code === 'declined' ? 'info' : 'error'); }
    return;
  }
  if (files.length === 1) return saveBlob(new Blob([files[0][1]], { type: 'model/stl' }), files[0][0]);
  const z = zipSync(Object.fromEntries(files.map(([n, b]) => [n, new Uint8Array(b)])), { level: 6 });
  saveBlob(new Blob([z], { type: 'application/zip' }), `${state.modelName}_${tl('teile')}.zip`);
}
// Saving: build the file in the worker so the window stays responsive. fallback: in the window
// Result of the check before saving as a short text
function checkSummary(checks) {
  if (!checks || !checks.length) return { text: '', bad: false };
  const fmtV = (v) => v < 1 ? fmt(v, 2) : fmt(v, 0);
  const probs = [];
  for (const c of checks) {
    const p = [];
    if (c.open || c.dup) p.push(tl('nicht dicht ({n} offene Kanten)', { n: c.open + c.dup }));
    if (c.inverted || c.volume <= 0) p.push(tl('Innen und außen vertauscht'));
    if (c.tiny) p.push(tln(c.tiny, '1 loser Splitter (zusammen {v} mm³)', '{n} lose Splitter (zusammen {v} mm³)', { v: fmtV(c.tinyVol) }));
    if (p.length) probs.push(`${c.name}: ${p.join(', ')}`);
  }
  if (!probs.length) return { text: ' ' + tln(checks.length, 'Geprüft: das Teil ist dicht und richtig orientiert.', 'Geprüft: alle {n} Teile sind dicht und richtig orientiert.'), bad: false };
  const list = probs.slice(0, 4).join('; ') + (probs.length > 4 ? ' ' + tl('und {n} weitere', { n: probs.length - 4 }) : '');
  return { text: ' ' + tl('Achtung, vor dem Drucken prüfen: {list}. Lose Splitter druckt der Slicer als eigene Krümel.', { list }), bad: true };
}
export async function saveExport(msg, name, type, info, fallback, note = '') {
  let z, checks = null;
  try { if (getWorker()) { const r = await workerCall(msg); z = r.data; checks = r.checks; } else z = fallback(); }
  catch (e) { console.warn('Speichern im Hintergrund fehlgeschlagen, baue im Fenster', e); z = fallback(); }
  const cs = checkSummary(checks); window.__lastChecks = checks;
  const done = () => status(tl('Gespeichert: {name}', { name }) + (info ? ` (${info})` : '') + '.' + cs.text + note, cs.bad ? 'warn' : 'ok');
  if (downloads) { try { await downloads.save({ filename: name, data: z }); done(); return true; } catch (e) { status(e.code === 'declined' ? tl('Speichern abgebrochen.') : tl('Speichern ist hier nicht möglich: {msg}', { msg: e.message || e.code }), e.code === 'declined' ? 'info' : 'error'); return false; } }
  else { saveBlob(new Blob([z], { type }), name); done(); return true; }
}
// STL of one or more parts (written and packed in the worker)
export function exportParts(list) {
  // list: [{ file, p }] or [{ file, stl }]
  const parts = list.map((q) => { if (q.stl) return { file: q.file, stl: q.stl }; const a = hiArrays(q.p) || meshArrays(q.p.m); return { file: q.file, name: q.p.name, pos: a.pos, tri: a.tri }; });
  const one = parts.length === 1 && !downloads;
  const name = one ? parts[0].file : parts.length === 1 ? parts[0].file.replace(/\.stl$/, '') + '.zip' : `${state.modelName}_${tl('teile')}.zip`;
  return busy(tl('Schreibe die STL-Dateien …'), () => saveExport({ job: 'export', kind: 'stl', parts, zip: !one }, name, one ? 'model/stl' : 'application/zip', '', () => {
    const files = list.map((q) => [q.file, new Uint8Array(q.stl || partSTL(q.p))]);
    return one ? files[0][1] : zipSync(Object.fromEntries(files), { level: 6 });
  }));
}
function saveBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  status(tl('Gespeichert: {name}', { name }), 'ok');
}

// Wire up event handlers and initial state; called once from app.js
export function setupExport() {
  $('export3mf').onclick = () => {
    if (!state.parts.length) return;
    busy(tl('Baue die 3MF-Datei …'), () => {
      // Dowel rows go onto the plates too; they are the smallest and end up behind the parts, so the parts lie as
      // in the view
      const bed = [Number($('bvx').value), Number($('bvy').value)];
      const dm = state.dowels.map((d) => dowelRow(d));
      // Parts that only fit turned flat on the plate are written turned
      const yaws = state.parts.map((p, i) => plateYawOf(p, i, true));
      const lay = C.plateLayout([...state.parts.map((p, i) => (yaws[i] ? yawBox(p, yaws[i]) : C.bbox(p.m))), ...dm.map((m) => C.bbox(m))], bed, plateGap);
      const turn = (P, y) => { if (!y) return P; const c = Math.cos(y), sn = Math.sin(y), o = new Float32Array(P.length); for (let k = 0; k < P.length; k += 3) { o[k] = P[k] * c - P[k + 1] * sn; o[k + 1] = P[k] * sn + P[k + 1] * c; o[k + 2] = P[k + 2]; } return o; };
      const objs = state.parts.map((p, i) => { const a = hiArrays(p) || meshArrays(p.m); return { name: p.name, pos: turn(a.pos, yaws[i]), tri: a.tri, color: p.color, offset: plateOffset(lay.items[i].off, p), paint: p.paint && p.paint.length === a.tri.length / 3 ? p.paint : null }; });
      state.dowels.forEach((d, i) => { const a = meshArrays(dm[i]); dm[i].delete(); objs.push({ name: tl('Dübel {i} ({n}×)', { i: i + 1, n: d.count }), pos: a.pos, tri: a.tri, color: 0xd9d9d9, offset: lay.items[state.parts.length + i].off }); });
      const name = `${state.modelName}_${tl('teile')}.3mf`;
      // Slicers do not take plates from a 3MF that is not their own project file: Bambu Studio and OrcaSlicer put
      // all parts around plate 1, their arrange command then creates the plates
      const note = lay.plates > 1 ? ' ' + tl('In Bambu Studio oder OrcaSlicer landen alle Teile zuerst auf Platte 1: einmal „Alle Objekte anordnen“ (Taste A) verteilt sie auf eigene Platten.') : '';
      return saveExport({ job: 'export', kind: '3mf', objs }, name, 'model/3mf', tln(state.parts.length, '1 Teil', '{n} Teile') + ', ' + tln(lay.plates, '1 Platte', '{n} Platten'), () => zipSync(C.build3MFFiles(objs), { level: 6 }), note);
    });
  };
  $('exportAll').onclick = () => {
    const list = state.parts.map((p) => ({ file: `${state.modelName}_${p.name}.stl`, p }));
    state.dowels.forEach((d, i) => { const m = dowelRow(d); list.push({ file: `${state.modelName}_${tl('duebel')}${i + 1}_x${d.count}.stl`, stl: C.toSTL(m, 'duebel') }); m.delete(); });
    exportParts(list);
  };
}
