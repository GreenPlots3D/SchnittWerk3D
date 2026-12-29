// Loading models: STL, OBJ, 3MF, STEP, repair messages, scaling and the demo model
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { ThreeMFLoader } from 'three/addons/loaders/3MFLoader.js';
import { zipTooLarge } from '../ziplimit.js';
import { readSlicerMeta } from './threemf-meta.js';
import * as C from '../core.js';
import { $, busy, fmt, reportError, safeFileName, state, status, W } from './context.js';
import { clearRegion } from './region-tool.js';
import { snapCut, trimHistory } from './history.js';
import { fromArrays, hiArrays, hiToArrays, meshArrays, partTriCount, toMeshPart } from './mesh.js';
import { explodeCache, explodeMax, frameCamera, rebuildMeshes, setExplodeCache } from './view.js';
import { setModel, setModelParts } from './parts.js';
import { loadProject } from './project.js';
import { clearSuggestions } from './suggest.js';
import { refreshAll } from './modes.js';
import { importInWorker } from './workers.js';
import { tl, tln, tlNum } from '../i18n.js';

// Short report of the automatic repair
function repairText(r) {
  if (!r) return '';
  const bits = [];
  if (r.holes) bits.push(tln(r.holes, '1 Loch geschlossen', '{n} Löcher geschlossen'));
  if (r.flipped) bits.push(tl('{n} verdrehte Flächen umgedreht', { n: tlNum(r.flipped) }));
  if (r.duplicates) bits.push(tl('{n} doppelte Flächen entfernt', { n: tlNum(r.duplicates) }));
  if (r.removed) bits.push(tl('{n} überzählige Flächen entfernt', { n: tlNum(r.removed) }));
  if (r.inverted) bits.push(tl('Innen und außen vertauscht, korrigiert'));
  return bits.length ? ' ' + tl('Automatisch repariert: {list}.', { list: bits.join(', ') }) : '';
}
// The import scale applies to one file only, then returns to 1, so a forgotten factor cannot shrink the next model
function scaleUsed() {
  const k = Number($('scale').value) || 1;
  if (k === 1) return '';
  $('scale').value = 1;
  return ' ' + tl('Mit Faktor {k} skaliert (Import-Einstellung, steht jetzt wieder auf 1).', { k: fmt(k, 2) });
}
function finishImport(m, f, extraMsg = '', hi = null) {
  m = toMeshPart(m); hiToArrays(hi);
  const b = C.bbox(m);
  const tr = [-(b.min[0] + b.max[0]) / 2, -(b.min[1] + b.max[1]) / 2, -b.min[2]];
  m = m.translate(tr);
  if (hi && hi.mesh) { const pos = hi.mesh.pos; for (let i = 0; i < pos.length; i += 3) { pos[i] += tr[0]; pos[i + 1] += tr[1]; pos[i + 2] += tr[2]; } }
  setModel(m, f.name, hi);
  const nb = C.bbox(m);
  let msg = tl('{name} geladen.', { name: f.name }) + extraMsg + scaleUsed() + ' ' + tl('Jetzt auf das Teil klicken, das abgetrennt werden soll.');
  if (Math.max(...nb.size) < 80) msg += ' ' + tl('Hinweis: Das Modell ist nur {h} mm hoch. Unter „Modell“ kannst du die Höhe ändern.', { h: fmt(nb.size[2], 0) });
  status(msg, 'ok');
}

// File with several separate bodies: each body becomes its own part
function finishImportMulti(list, f, extraMsg = '', headline = '') {
  for (const x of list) { x.m = toMeshPart(x.m); hiToArrays(x.hi); }
  const B = list.map((x) => C.bbox(x.m));
  const mn = [0, 1, 2].map((k) => Math.min(...B.map((b) => b.min[k]))), mx = [0, 1, 2].map((k) => Math.max(...B.map((b) => b.max[k])));
  const tr = [-(mn[0] + mx[0]) / 2, -(mn[1] + mx[1]) / 2, -mn[2]];
  for (const x of list) {
    x.m = x.m.translate(tr);
    if (x.hi && x.hi.mesh) { const pos = x.hi.mesh.pos; for (let i = 0; i < pos.length; i += 3) { pos[i] += tr[0]; pos[i + 1] += tr[1]; pos[i + 2] += tr[2]; } }
  }
  setModelParts(list, f.name);
  status((headline || tl('{name} geladen: {n} getrennte Körper, jeder ist ein eigenes Teil.', { name: f.name, n: list.length })) + extraMsg + scaleUsed() + ' ' + tl('Teile lassen sich einzeln weiter schneiden.'), 'ok');
}

async function loadFile(f) {
  const ext = f.name.split('.').pop().toLowerCase();
  if (ext === 'schnittwerk') { loadProject(f); return; }
  state.modelName = safeFileName(f.name.replace(/\.[^.]+$/, ''));
  if (ext === 'stl' || ext === 'obj') {
    status(tl('Lese {name} ({mb} MB) …', { name: f.name, mb: (f.size / 1e6).toFixed(0) }), 'busy');
    const buf = await f.arrayBuffer();
    document.body.classList.add('is-busy');
    try {
      const t0 = performance.now();
      const res = await importInWorker(buf, ext, f.name);
      if (res && res.bodies) {
        const list = res.bodies.map((r) => ({ m: fromArrays({ pos: r.pos, tri: r.tri }), hi: r.hiPos ? { mesh: { pos: r.hiPos, tri: r.hiTri }, man: null } : null }));
        const rep = res.bodies.map((r) => repairText(r.repair)).filter(Boolean);
        finishImportMulti(list, f, (rep.length ? ' ' + tl('Repariert: {n} Körper.', { n: rep.length }) : '') + ` (${Math.round((performance.now() - t0) / 1000)} s)`);
        return;
      }
      if (res) {
        const m = fromArrays({ pos: res.pos, tri: res.tri });
        const hi = res.hiPos ? { mesh: { pos: res.hiPos, tri: res.hiTri }, man: null } : null;
        const extra = hi ? ' ' + tl('{n} Dreiecke. Angezeigt, geschnitten und gespeichert wird das Original in voller Auflösung.', { n: tlNum(res.original) }) : '';
        finishImport(m, f, repairText(res.repair) + extra + ` (${Math.round((performance.now() - t0) / 1000)} s)`, hi);
        return;
      }
    } catch (e) { reportError(e); return; }
    finally { document.body.classList.remove('is-busy'); }
  }
  loadFileMain(f);
}

async function loadFileMain(f) {
  const e = { target: { value: '' } };
  const buf = await f.arrayBuffer();
  const ext = f.name.split('.').pop().toLowerCase();
  if ((ext === 'step' || ext === 'stp') && !occt) {
    status(tl('Lade STEP-Importer (ca. 7 MB, nur beim ersten Mal) …'), 'busy');
    try { occt = await loadOcct(); }
    catch (err) { status(tl('STEP-Importer konnte nicht geladen werden. In der Web-Vorschau ist das gesperrt, in der Desktop-App funktioniert es. Alternativ: STEP im CAD als STL/3MF exportieren.'), 'error'); e.target.value = ''; return; }
  }
  if (ext === '3mf') { await loadThreeMF(f, buf); return; }
  state.modelName = safeFileName(f.name.replace(/\.[^.]+$/, ''));
  busy(tl('Lade {name} …', { name: f.name }), () => {
    let soup;
    if (ext === 'stl') {
      let g; try { g = new STLLoader().parse(buf); } catch { throw new Error(tl('Die STL-Datei ist beschädigt und lässt sich nicht lesen.')); }
      soup = g.getAttribute('position').array;
    } else if (ext === 'obj') {
      const obj = new OBJLoader().parse(new TextDecoder().decode(buf));
      obj.updateMatrixWorld(true);
      soup = joinChunks(meshChunks(obj));
      status(tl('Hinweis: OBJ hat keine Einheit. Falls die Maße nicht stimmen, rechts unter „Modell“ die Höhe ändern.'), 'warn');
    } else if (ext === 'step' || ext === 'stp') {
      if (!occt) throw new Error(tl('STEP-Import ist noch nicht bereit.'));
      const r = occt.ReadStepFile(new Uint8Array(buf), { linearUnit: 'millimeter', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.0008, angularDeflection: 0.25 });
      soup = C.occtResultToTriangles(r);
    } else throw new Error(tl('Dateityp nicht unterstützt. Bitte STL, 3MF, STEP oder OBJ verwenden.'));
    importSoup(soup, f, false);
  });
}
// Open a triangle list as one model, or as one part per connected body when that setting is on (keepWhole skips it)
function importSoup(soup, f, keepWhole) {
  const scale = Number($('scale').value) || 1;
  if (scale !== 1) { soup = Float32Array.from(soup, (v) => v * scale); }
  if (!keepWhole && $('splitBodies').checked) {
    const sp = C.splitBodies(soup);
    if (sp.bodies.length > 1) {
      const maxTri = Number($('maxTri').value) || 0, nTri = soup.length / 9;
      const list = sp.bodies.map((b) => {
        let m = C.manifoldFromTriangles(b); let hi = null;
        const budget = maxTri > 0 ? Math.max(30000, Math.round(maxTri * (b.length / 9) / nTri)) : 0;
        if (budget > 0 && m.numTri() > budget) { const s = C.simplifyToBudget(m, budget); if (s.changed) { hi = { man: m, mesh: null }; m = s.m; } }
        return { m, hi };
      });
      for (const x of list) if (x.hi && x.hi.man) { /* the original is moved via mesh in finishImportMulti */ const a = meshArrays(x.hi.man); x.hi.man.delete(); x.hi = { mesh: a, man: null }; }
      finishImportMulti(list, f);
      return;
    }
  }
  let m = C.manifoldFromTriangles(soup);
  const original = m.numTri();
  const maxTri = Number($('maxTri').value) || 0;
  let extra = repairText(m.repairReport);
  let hi = null;
  if (maxTri > 0 && original > maxTri) { const s = C.simplifyToBudget(m, maxTri); if (s.changed) { hi = { man: m, mesh: null }; m = s.m; extra = ' ' + tl('{n} Dreiecke. Angezeigt, geschnitten und gespeichert wird das Original in voller Auflösung.', { n: tlNum(original) }); } }
  finishImport(m, f, extra, hi);
}
const meshChunks = (root) => {
  const chunks = [];
  root.traverse((o) => {
    if (!o.isMesh) return;
    let g = o.geometry.clone(); g.applyMatrix4(o.matrixWorld);
    if (g.index) g = g.toNonIndexed();
    chunks.push(g.getAttribute('position').array);
  });
  return chunks;
};
function joinChunks(chunks) {
  const out = new Float32Array(chunks.reduce((s, c) => s + c.length, 0)); let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

// ---------- 3MF: the objects of the file become parts ----------
// One entry per object of the file (build item): name, colour and triangles with the placement applied. Settings
// files of Bambu Studio / OrcaSlicer / PrusaSlicer add names and filament colours and mark helper bodies
// (modifiers, negative bodies, blockers), which are left out. skipped counts the left-out helper bodies.
function threeMFObjects(buf) {
  if (zipTooLarge(new Uint8Array(buf))) throw new Error(tl('Die Datei würde entpackt unrealistisch groß und wird nicht geöffnet (beschädigt oder manipuliert).'));
  const root = new ThreeMFLoader().parse(buf);
  root.updateMatrixWorld(true);
  const sm = readSlicerMeta(buf), items = []; let skipped = 0;
  const arrayOf = (o) => { let g = o.geometry.clone(); g.applyMatrix4(o.matrixWorld); if (g.index) g = g.toNonIndexed(); return g.getAttribute('position').array; };
  root.children.forEach((node, idx) => {
    const meshes = []; node.traverse((o) => { if (o.isMesh) meshes.push(o); });
    const so = sm && sm.objs.get(sm.ids[idx]);
    let arrays = meshes.map(arrayOf), keepParts = null;
    if (so && so.parts.length) {
      if (so.parts[0].first !== undefined) {
        // PrusaSlicer: one mesh, the parts are triangle ranges
        if (arrays.length === 1 && so.parts.every((p) => p.last < arrays[0].length / 9)) {
          const a = arrays[0]; keepParts = so.parts.filter((p) => p.keep);
          arrays = keepParts.map((p) => a.subarray(p.first * 9, (p.last + 1) * 9));
          skipped += so.parts.length - keepParts.length;
        }
      } else if (so.parts.length === meshes.length) {
        // Bambu Studio / OrcaSlicer: one mesh per part, in the order of the settings file
        keepParts = so.parts.filter((p) => p.keep);
        arrays = arrays.filter((_, j) => so.parts[j].keep);
        skipped += so.parts.length - keepParts.length;
      }
    }
    const soup = joinChunks(arrays);
    if (soup.length < 9) return;
    let name = String((so && so.name) || node.name || '').trim(), colour = null, most = 0;
    if (!name) for (const o of meshes) if (!name) name = String(o.name || '').trim();
    // the colour of the file's own material, unless it is the loader's stand-in or colours sit on the vertices
    for (const o of meshes) {
      const mat = Array.isArray(o.material) ? null : o.material, n = o.geometry.getAttribute('position').count;
      if (mat && mat.color && !mat.vertexColors && !mat.map && mat.name !== ThreeMFLoader.DEFAULT_MATERIAL_NAME && n > most) { colour = mat.color.getHex(); most = n; }
    }
    // otherwise the slicer's filament colour of the object's extruder (or of its first kept part)
    if (colour === null && sm && so) colour = sm.colour((keepParts && keepParts.length ? keepParts[0].extruder : null) || so.extruder);
    items.push({ soup, name: name.slice(0, 40), color: colour });
  });
  items.skipped = skipped;
  return items;
}
async function loadThreeMF(f, buf) {
  let items = null;
  await busy(tl('Lade {name} …', { name: f.name }), () => { items = threeMFObjects(buf); });
  if (!items) return;
  if (!items.length) { reportError(new Error(tl('Die 3MF-Datei enthält keine Körper.'))); return; }
  let mode = 'whole';
  if (items.length >= 2) {
    mode = $('import3mf').value;
    if (mode === 'ask') {
      mode = await askImportMode(items.length);
      if (!mode) { status(tl('Öffnen abgebrochen.'), 'info'); return; }
    }
  }
  state.modelName = safeFileName(f.name.replace(/\.[^.]+$/, ''));
  await busy(tl('Lade {name} …', { name: f.name }), () => {
    if (mode !== 'split') { importSoup(joinChunks(items.map((x) => x.soup)), f, items.length >= 2); return; }
    const scale = Number($('scale').value) || 1, maxTri = Number($('maxTri').value) || 0;
    const nTri = items.reduce((s, x) => s + x.soup.length / 9, 0);
    const list = []; let skipped = 0;
    for (const it of items) {
      try {
        const soup = scale !== 1 ? Float32Array.from(it.soup, (v) => v * scale) : it.soup;
        let m = C.manifoldFromTriangles(soup), hi = null;
        const budget = maxTri > 0 ? Math.max(30000, Math.round(maxTri * (soup.length / 9) / nTri)) : 0;
        if (budget > 0 && m.numTri() > budget) { const s = C.simplifyToBudget(m, budget); if (s.changed) { hi = { man: m, mesh: null }; m = s.m; } }
        if (hi) { const a = meshArrays(hi.man); hi.man.delete(); hi = { mesh: a, man: null }; }
        list.push({ m, hi, name: it.name, color: it.color ?? undefined });
      } catch { skipped++; }
    }
    if (!list.length) throw new Error(tl('Kein Teil der Datei ließ sich lesen. Bitte vorher im Slicer oder in 3D Builder reparieren.'));
    finishImportMulti(list, f, skipped ? ' ' + tln(skipped, '1 Teil ließ sich nicht lesen und fehlt.', '{n} Teile ließen sich nicht lesen und fehlen.') : '',
      importHeadline(f, list, items.skipped));
  });
}
// Status line after a split 3MF import: says only what really came from the file
function importHeadline(f, list, helpers) {
  const named = list.filter((x) => x.name).length === list.length, coloured = list.filter((x) => x.color !== undefined).length === list.length;
  const head = named && coloured ? tl('{name} geladen: {n} Teile mit Namen und Farben aus der Datei.', { name: f.name, n: list.length })
    : named ? tl('{name} geladen: {n} Teile mit Namen aus der Datei, ohne Farben (der Slicer legt sie nicht ab).', { name: f.name, n: list.length })
    : coloured ? tl('{name} geladen: {n} Teile mit Farben aus der Datei, ohne Namen.', { name: f.name, n: list.length })
    : tl('{name} geladen: {n} Teile aus der Datei, ohne Namen und Farben.', { name: f.name, n: list.length });
  return head + (helpers ? ' ' + tln(helpers, '1 Hilfskörper (Modifikator oder Negativkörper) wurde nicht mitgeladen.', '{n} Hilfskörper (Modifikatoren oder Negativkörper) wurden nicht mitgeladen.') : '');
}
// Ask how a 3MF with several objects is to be opened; null = cancelled
function askImportMode(n) {
  const dlg = $('importDlg');
  $('importTitle').textContent = tl('Diese Datei enthält {n} Teile', { n });
  dlg.querySelector('input[name=importMode][value=split]').checked = true;
  $('importRemember').checked = false;
  dlg.returnValue = '';
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => {
      if (dlg.returnValue !== 'ok') { resolve(null); return; }
      const mode = dlg.querySelector('input[name=importMode]:checked').value;
      if (mode && $('importRemember').checked) { $('import3mf').value = mode; save3mfMode(); }
      resolve(mode);
    }, { once: true });
    dlg.showModal();
    dlg.querySelector('input[name=importMode]:checked').focus();
  });
}
const MODE_KEY = 'schnittwerk.import3mf';
function save3mfMode() { try { localStorage.setItem(MODE_KEY, $('import3mf').value); } catch { /* storage unavailable */ } }
let occt = null;
const OCCT_BASE = window.SCHNITTWERK_OCCT_BASE || 'https://cdn.jsdelivr.net/npm/occt-import-js@0.0.23/dist/';
function loadOcct() {
  return new Promise((resolve, reject) => {
    const go = () => window.occtimportjs({ locateFile: (f) => OCCT_BASE + f }).then(resolve, reject);
    if (window.occtimportjs) return go();
    const sc = document.createElement('script');
    sc.src = OCCT_BASE + 'occt-import-js.js';
    sc.onload = go; sc.onerror = () => reject(new Error(tl('Script nicht ladbar')));
    document.head.append(sc);
  });
}
export function loadDemo() {
  // Sample figure "warrior" from a distance function: soft transitions (neck, arms) and a sword with a sharp
  // crease at the fist
  const len = (x, y, z) => Math.hypot(x, y, z);
  const sphere = (p, c, r) => r - len(p[0] - c[0], p[1] - c[1], p[2] - c[2]);
  const ell = (p, c, r) => { const q = [(p[0] - c[0]) / r[0], (p[1] - c[1]) / r[1], (p[2] - c[2]) / r[2]]; return (1 - len(...q)) * Math.min(...r); };
  const capsule = (p, a, b, r) => { const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], ap = [p[0] - a[0], p[1] - a[1], p[2] - a[2]]; let t = (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / (ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2); t = Math.max(0, Math.min(1, t)); return r - len(ap[0] - ab[0] * t, ap[1] - ab[1] * t, ap[2] - ab[2] * t); };
  const smax = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.max(a, b) + h * h * k * 0.25; };
  const sdf = (p) => {
    let d = ell(p, [0, 0, 95], [34, 22, 45]);
    d = smax(d, sphere(p, [0, 0, 162], 24), 6);
    d = smax(d, capsule(p, [0, 0, 130], [0, 0, 145], 11), 8);
    d = smax(d, capsule(p, [-30, 0, 125], [-48, -10, 80], 10), 6);
    d = smax(d, capsule(p, [30, 0, 125], [42, -18, 85], 10), 6);
    d = smax(d, sphere(p, [42, -20, 80], 12), 4);
    d = smax(d, capsule(p, [-14, 0, 60], [-16, 0, 12], 13), 6);
    d = smax(d, capsule(p, [14, 0, 60], [16, 0, 12], 13), 6);
    d = Math.max(d, Math.min(8 - Math.abs(p[1] + 22), 3 - Math.abs(p[0] - 42), 150 - p[2], p[2] - 15));
    d = Math.max(d, Math.min(45 - len(p[0], p[1], 0), 10 - p[2], p[2]));
    return d;
  };
  busy(tl('Erzeuge Beispielfigur …'), () => {
    const m = W.Manifold.levelSet(sdf, { min: [-60, -50, -1], max: [60, 50, 190] }, 1.5);
    state.modelName = 'beispiel_krieger';
    setModel(m, tl('Beispielfigur'));
    status(tl('Beispielfigur geladen. Mit dem Zauberstab auf Kopf, Schwert oder einen Arm klicken. Eigenes Modell über „Öffnen“ laden oder ins Fenster ziehen.'), 'info');
  });
}

// Wire up event handlers and initial state; called once from app.js
export function setupLoad() {
  try { const v = localStorage.getItem(MODE_KEY); if (v === 'split' || v === 'whole') $('import3mf').value = v; } catch { /* storage unavailable */ }
  $('import3mf').onchange = save3mfMode;
  $('importOk').onclick = () => $('importDlg').close('ok');
  $('importCancel').onclick = () => $('importDlg').close('');
  $('file').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) loadFile(f); };
  // Drag & drop a file into the window
  window.addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('drop-hover'); });
  window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('drop-hover'); });
  window.addEventListener('drop', (e) => {
    e.preventDefault(); document.body.classList.remove('drop-hover');
    const f = e.dataTransfer?.files?.[0]; if (f) loadFile(f);
  });
  $('applyHeight').onclick = () => {
    if (!state.parts.length || state.working) return;
    const h = Number($('targetH').value);
    const bs = state.parts.map((p) => C.bbox(p.m));
    const z0 = Math.min(...bs.map((b) => b.min[2])), z1 = Math.max(...bs.map((b) => b.max[2]));
    if (!(h > 0) || !(z1 - z0 > 0)) return;
    const k = h / (z1 - z0);
    if (Math.abs(k - 1) < 1e-6) { status(tl('Das Modell ist schon {h} mm hoch.', { h: fmt(h, 0) }), 'info'); return; }
    const fresh = state.parts.every((p) => p.fromImport);
    // After cutting: scale all parts together. Connectors already drilled would grow with them.
    if (!fresh && state.parts.some((p) => p.conn) && !window.confirm(tl('Einige Teile haben schon Magnet-, Dübel- oder Zapfenlöcher. Beim Skalieren ändern sich auch diese Löcher, Magnete und Dübel passen danach nicht mehr.\n\nBesser: erst die Größe ändern, dann die Verbinder setzen (Rückgängig bis vor die Verbinder).\n\nTrotzdem skalieren?'))) return;
    busy(tl('Skaliere …'), () => {
      const scaleHi = (p) => { if (!p.hi) return null; const a = hiArrays(p); const pos = new Float32Array(a.pos.length); for (let i = 0; i < pos.length; i++) pos[i] = a.pos[i] * k; return { mesh: { pos, tri: a.tri }, man: null }; };
      if (fresh) {
        setModelParts(state.parts.map((p) => ({ m: p.m.scale(k), hi: scaleHi(p), paint: p.paint || null })), tl('Modell'));
      } else {
        state.history.push(snapCut(tl('Größe ändern'))); state.redo = []; trimHistory();
        state.parts = state.parts.map((p) => ({ ...p, m: p.m.scale(k), hi: scaleHi(p), mesh: null, pick: null, topo: null, _seams: null, _arr: null, center: null, userOff: p.userOff ? p.userOff.map((x) => x * k) : null, plateOff: null }));
        state.dowels = state.dowels.map((d) => ({ ...d, m: d.m.scale(k) }));
        state.modelCenter = state.modelCenter.map((x) => x * k); state.modelDiag *= k; setExplodeCache({ key: '', dirs: null });
        const ex = Number($('explode').value); $('explode').max = explodeMax(); $('explode').value = Math.min(ex, Number($('explode').max));
        clearSuggestions(); clearRegion(); rebuildMeshes(); frameCamera(); refreshAll();
        const nb = [0, 1, 2].map((j) => Math.max(...state.parts.map((p) => C.bbox(p.m).max[j])) - Math.min(...state.parts.map((p) => C.bbox(p.m).min[j])));
        const tri = state.parts.reduce((s2, p) => s2 + partTriCount(p), 0), vol = state.parts.reduce((s2, p) => s2 + p.m.volume(), 0);
        $('modelInfo').textContent = `${tl('Modell')}: ${fmt(nb[0])} × ${fmt(nb[1])} × ${fmt(nb[2])} mm · ${tln(state.parts.length, '1 Teil', '{n} Teile')} · ${tl('{n} Dreiecke', { n: tlNum(tri) })} · ${fmt(vol / 1000)} cm³`;
      }
      status(fresh ? tl('Auf {h} mm Höhe skaliert. Rückgängig mit Strg+Z.', { h: fmt(h, 0) }) : tl('Auf {h} mm Höhe skaliert, alle {n} Teile gemeinsam (Faktor {k}). Rückgängig mit Strg+Z.', { h: fmt(h, 0), n: state.parts.length, k: fmt(k, 3) }), 'ok');
    });
  };
  $('demo').onclick = () => loadDemo();
  $('emptyOpen').onclick = () => $('file').click();
  $('emptyDemo').onclick = () => loadDemo();
}
