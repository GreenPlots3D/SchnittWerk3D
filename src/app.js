// Entry point of the user interface. The feature modules live in src/ui/ and only declare state and functions;
// their event handlers are wired up here, in a fixed order, before the geometry kernel is started.
import * as THREE from 'three';
import Module from 'manifold-3d';
import * as C from './core.js';
import * as R from './region.js';
import * as J from './joints.js';
import { $, downloads, setDownloads, setW, setWasmBin, state, status, W, wasmBin, setupContext } from './ui/context.js';
import { asug, recomputeRegion, reg, regionClick, runAutoParts, topoOf, setupRegionTool } from './ui/region-tool.js';
import { seamsOf } from './ui/joint-tool.js';
import { builtRecs, joint, jointConn, jointPinsFull, jointRedraw, jprof, partLoArrays, renderJointPanel, setupJointTool } from './ui/joint-tool.js';
import { manualFor, setupConnectors } from './ui/connectors.js';
import { camera, controls, previewGroup, renderer, scene } from './ui/scene.js';
import { hiArrays, hiManifold, partTriCount, realManifold } from './ui/mesh.js';
import { exportArrays, paintWholePart, setupPaint } from './ui/paint.js';
import { workerCallSide } from './ui/workers.js';
import { xfInfo, xfm, xfPending, xfRot, setupTransform } from './ui/transform.js';
import { applyExplode, currentPlateLayout, plateGap, setupView } from './ui/view.js';
import { hitAt, setupPointer } from './ui/pointer.js';
import { cur } from './ui/parts.js';
import { asList, autosaveNow, loadProject, setupProject } from './ui/project.js';
import { planeOffset, setupCutPlane } from './ui/cut-plane.js';
import { contourChanged, contourDepth, contourExtHit, contourFollowing, contourShadeCover, xf, setupContour } from './ui/contour.js';
import { lassoClick, lassoClose, setupLasso } from './ui/lasso.js';
import { setupPathGlass, pickState, glassHit } from './ui/path-glass.js';
import { pathGlassWanted } from './ui/stub-ghost.js';
import { convertToPath, setupWandPath } from './ui/wand-path.js';
import { brushCursor, setupBrush } from './ui/brush.js';
import { insideGrid, insideRay, pathPreviewLines, pathPreviewOffOriginal, pathPreviewState, pointInside } from './ui/region-preview.js';
import { setMode, setupModes } from './ui/modes.js';
import { setupLoad } from './ui/load.js';
import { setupCut } from './ui/cut.js';
import { setupRecut } from './ui/recut.js';
import { setupModeling } from './ui/modeling.js';
import { setupSplit } from './ui/split.js';
import { posesOf, rememberCuts, setupBed } from './ui/bed.js';
import { setupExport } from './ui/export.js';
import { setupSuggest } from './ui/suggest.js';
import { setupMaterials } from './ui/materials.js';
import { setupSettings } from './ui/settings.js';
import { scrubText, setupReport } from './ui/report.js';
import { setupHistory } from './ui/history.js';
import { setupHandTool } from './ui/hand-tool.js';
import { arrowScreens, setupPullArrows } from './ui/pull-arrow.js';
import { partLabelLayoutTime, partLabelScreens, setupPartLabels } from './ui/part-labels.js';
import { setupStubHandles, stubFollowState, stubHandleScreens } from './ui/stub-handles.js';
import { depthHandleScreens, setupContourDepth } from './ui/contour-depth.js';
import { setupPrinter } from './ui/printer.js';
import { setupLayout } from './ui/layout.js';
import { missingTexts, setupI18n, tl } from './i18n.js';
import { setupLanguage } from './ui/language.js';

setupI18n();
setupContext();
setupPaint();
setupCut();
setupRecut();
setupTransform();
setupModeling();
setupSplit();
setupBed();
setupView();
setupPointer();
setupProject();
setupExport();
setupContour();
setupSuggest();
setupRegionTool();
setupLasso();
setupPathGlass();
setupWandPath();
setupConnectors();
setupBrush();
setupModes();
setupSettings();
setupReport();
setupMaterials();
setupJointTool();
setupHistory();
setupCutPlane();
setupHandTool();
setupPullArrows();
setupPartLabels();
setupStubHandles();
setupContourDepth();
setupPrinter();
setupLoad();
setupLayout();
setupLanguage();

// ---------- Start ----------
(async () => {
  status(tl('Lade Geometrie-Kern …'), 'busy');
  try {
    const b64 = document.getElementById('manifold-wasm').textContent.trim();
    const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    setWasmBin(bin.slice());
    setW(await Module({ wasmBinary: bin }));
    W.setup();
    C.initCore(W);
    R.initRegion(W);
  } catch (e) { console.error(e); status('Geometrie-Kern konnte nicht geladen werden: ' + (e.message || e), 'error'); return; }
  try { setDownloads(await window.claude?.use?.('downloads')); } catch { setDownloads(null); }
  setMode('region');
  // Start with an empty scene; the welcome card offers opening a file or the sample figure
  document.body.classList.add('app-ready');
  status(tl('Bereit. Modell über „Öffnen“ laden oder ins Fenster ziehen.'), 'info');
})();

// For automated tests: world point -> screen coordinates
window.__schnittwerk = {
  get arrows() { return arrowScreens(); },
  get labels() { return partLabelScreens(); },
  get selected() { return state.selected; },
  get partNames() { return state.parts.map((p) => [p.name, p.color, +p.m.volume().toFixed(1)]); },
  labelLayoutTime: () => partLabelLayoutTime(),
  // Test helper: can part i be pulled out of part j straight along dir without running into it?
  async slideInfo(i, j, dir) { const r = await workerCallSide({ job: 'slideCheck', mov: exportArrays(state.parts[i]), fix: exportArrays(state.parts[j]), dir }); return { free: r.straight.free === Infinity ? Infinity : +r.straight.free.toFixed(2), vol: +(r.straight.vol || 0).toFixed(3) }; },
  async slideFree(i, j, dir) { const r = await workerCallSide({ job: 'slideCheck', mov: exportArrays(state.parts[i]), fix: exportArrays(state.parts[j]), dir }); return r.straight.free === Infinity; },
  get picked() { return state.picked; },
  get pullDirs() { return state.parts.map((p) => p._pullDir && p._pullDir.map((v) => +v.toFixed(3))); },
  get stubHandles() { return stubHandleScreens(); },
  get depthHandles() { return depthHandleScreens(); },
  get ghosted() { return state.parts.map((p) => !!(p.mesh && p.mesh.userData.preGhost)); },
  // Test helper: per painted part, its colour overlays: how many are glassy and their current colours
  get paintGlass() { return state.parts.filter((p) => p.mesh).map((p) => { const o = p.mesh.children.filter((c) => c.userData.paintSlot); return { n: o.length, glassy: o.filter((c) => c.userData.preGhost).length, colors: o.map((c) => c.userData.preGhost ? c.userData.preGhost.color.getHexString() : c.material.color.getHexString()), glassColors: o.filter((c) => c.userData.preGhost).map((c) => c.material.color.getHexString()) }; }).filter((x) => x.n); },
  setPull(i, v) { state.parts[i].pull = v; applyExplode(); },
  get pulls() { return state.parts.map((p) => +(p.pull || 0).toFixed(2)); },
  i18nMissing: () => missingTexts(),
  reportScrub: (s) => scrubText(s),
  // Test helper: for every part with a cut face towards a bigger part, the share of its displayed movement relative
  // to that part that goes along the face's pull direction (1 = straight off the face); smallest value and count
  explodeCheck() { const P = state.parts, vol = P.map((p) => p.m.volume()); let min = Infinity, n = 0; P.forEach((p, i) => { const s = seamsOf(i).find((x) => vol[x.b] > vol[i]); if (!s || !p.mesh) return; const d = J.capExplodeDir(s.cap), q = P[s.b].mesh.position, r = [p.mesh.position.x - q.x, p.mesh.position.y - q.y, p.mesh.position.z - q.z], L = Math.hypot(...r); if (L < 1e-6) return; n++; min = Math.min(min, -(r[0] * d[0] + r[1] * d[1] + r[2] * d[2]) / L); }); return { n, min: n ? +min.toFixed(3) : null }; },
    async poses(i) { await rememberCuts(); const p = state.parts[i]; const ps = await posesOf(p); return { cuts: p.cutDirs || [], poses: [...ps], current: ps.current }; },
  get dowelList() { return state.dowels.map((d) => [d.label, d.count]); },
  get jointCo() { const co = jointConn(); return co && { r: co.radius, len: co.length, from: co.autoFrom, pins: joint.pins.length, ne: joint.cap && joint.cap.edges.length, nt: joint.cap && joint.cap.tris.length, area: joint.cap && Math.round(joint.cap.area) }; },
  get stubFollow() { return stubFollowState(); },
  // Test helpers: the selection now shown (size, lines, part) and how often it was worked out in full
  regionSig() { const L = reg.lab; let n = 0; if (L) for (let f = 0; f < L.length; f++) n += L[f]; const c = reg.plan && reg.plan.caps[0]; return { n, caps: reg.plan ? reg.plan.caps.length : 0, loop: c ? c.loop.length : 0, part: reg.partIdx, plans: window.__regionPlans || 0 }; },
  regionRecompute() { return recomputeRegion(); },
  partBox() { const p = cur(); if (!p) return null; const b = C.bbox(p.m); return { min: b.min.map((x) => +x.toFixed(2)), max: b.max.map((x) => +x.toFixed(2)), rotQ: p.rotQ || null }; },
  // Centre of the current selection (position within the part, without offset) and a boundary triangle
  selCenter() { const p = cur(), T = p.topo, L = reg.lab || reg.sel; if (!T || !L) return null; let c = [0, 0, 0], n = 0, edge = -1; for (let f = 0; f < T.nT; f++) if (L[f]) { n++; for (let k = 0; k < 3; k++) c[k] += T.cen[f * 3 + k]; if (edge < 0) for (let k = 0; k < 3; k++) { const g = T.nbr[f * 3 + k]; if (g >= 0 && !L[g]) edge = f; } } if (!n) return null; const off = p.mesh.position; return { c: c.map((v, k) => v / n ), edge: edge >= 0 ? [0, 1, 2].map((k) => T.cen[edge * 3 + k]) : null, ops: reg.ops.map((o) => o.kind + ':' + o.op) }; },
  wandAdd(face, shift) { regionClick(state.selected, { faceIndex: face }, { shiftKey: !!shift, altKey: false, button: 0 }); },
  get jointBuilt() { return builtRecs(joint.a, joint.b).map((r) => ({ mode: r.mode, count: r.count, label: r.label, tilts: r.pins.map((q) => q.tilt) })); },
  jointSelect(i) { joint.sel = i; renderJointPanel(); jointRedraw(); },
  paintWhole(i) { paintWholePart(i); },
  autoParts() { return runAutoParts(); },
  sugFaces(id, k) { const o = asug.owner, L = []; for (let f = 0; f < o.length; f++) if (o[f] === id) L.push(f); const out = []; for (let i = 0; i < k; i++) out.push(L[Math.floor(((i + 0.5) / k) * L.length * 0.999)]); return out; },
  sugIoU(id) { const o = asug.owner, w = reg.ops[0] && reg.ops[0].wf; if (!o || !w) return null; const T = state.parts[reg.partIdx].topo; const sel = new Uint8Array(o.length); for (const f of w) sel[f] = 1; let i = 0, u = 0, s = 0, a = 0; for (let f = 0; f < o.length; f++) { const x = o[f] === id, y = sel[f]; if (x && y) i += T.area[f]; if (x || y) u += T.area[f]; if (x) s += T.area[f]; if (y) a += T.area[f]; } return { iou: +(i / u).toFixed(2), size: +(a / s).toFixed(2) }; },
  get regDiff() { const p = state.parts[reg.partIdx], T = p && p.topo, o = reg.ops[0]; if (!T || !o || !o.wf || !reg.lab) return null; const raw = new Uint8Array(T.nT); for (const f of o.wf) raw[f] = 1; let a = 0, add = 0, rem = 0, n = 0, na = 0, nr = 0; for (let f = 0; f < T.nT; f++) { if (raw[f]) { a += T.area[f]; n++; } if (reg.lab[f] && !raw[f]) { add += T.area[f]; na++; } if (!reg.lab[f] && raw[f]) { rem += T.area[f]; nr++; } } return { n, na, nr, add: +(add / a).toFixed(3), rem: +(rem / a).toFixed(3) }; },
  get autoInfo() { return { n: asug.parts.length, parts: asug.parts.map((p) => ({ seed: p.seed, frac: +p.frac.toFixed(4), score: p.score, c: p.center.map((v) => +v.toFixed(1)) })), visible: !!(asug.mesh && asug.mesh.visible) }; },
  get loPos() { return cur().m.pos; },
  borderChain(n) { const p = state.parts[reg.partIdx], T = p && p.topo; if (!T || !reg.lab) return []; const L = reg.lab; const isB = (f) => L[f] && [0, 1, 2].some((k) => { const g = T.nbr[f * 3 + k]; return g >= 0 && !L[g]; }); let f0 = -1; for (let f = 0; f < T.nT; f++) if (isB(f)) { f0 = f; break; } if (f0 < 0) return []; const out = [f0], seen = new Set([f0]); let cur = f0; while (out.length < n) { let nx = -1; const q = [cur], d = new Map([[cur, 0]]); for (let i = 0; i < q.length && nx < 0; i++) { const x = q[i]; for (let k = 0; k < 3; k++) { const g = T.nbr[x * 3 + k]; if (g < 0 || d.has(g)) continue; d.set(g, d.get(x) + 1); if (d.get(g) > 6) continue; if (isB(g) && !seen.has(g) && d.get(g) >= 3) { nx = g; break; } q.push(g); } } if (nx < 0) break; out.push(nx); seen.add(nx); cur = nx; } const o = p.mesh.position; return out.map((f) => [T.cen[f * 3], T.cen[f * 3 + 1], T.cen[f * 3 + 2]]); },
  // Test helper: area of paper-thin fins on a part (mm²)
  async thinArea(i) { return (await workerCallSide({ job: 'thin', a: exportArrays(state.parts[i]) })).area; },
  // Test helper: largest overlap between two parts (mm³, in one piece; slivers along a shared cut face are tiny), with the pair
  async overlapMax() { const P = state.parts; let best = { v: 0, i: -1, j: -1, sum: 0 }; for (let i = 0; i < P.length; i++) for (let j = i + 1; j < P.length; j++) { const r = await workerCallSide({ job: 'overlap', a: exportArrays(P[i]), b: exportArrays(P[j]) }); if (r.piece > best.v) best = { v: +r.piece.toFixed(4), i, j, sum: +r.v.toFixed(3) }; } return best; },
  get meshPos() { return state.parts.map((p) => p.mesh ? [p.mesh.position.x, p.mesh.position.y, p.mesh.position.z].map((v) => +v.toFixed(1)) : null); },
  // Test helper: point the camera from eye at target (world coordinates)
  view(target, eye) { camera.position.set(...eye); controls.target.set(...target); controls.update(); },
  noRender() { renderer.setAnimationLoop(() => { controls.update(); camera.updateMatrixWorld(); }); },
  wandClick(face, m) { regionClick(state.selected, { faceIndex: face }, { shiftKey: !!m.shift, altKey: !!m.alt, button: 0 }); },
  // Test helper: world-space bounding box of every part as currently displayed (working mesh with mesh
  // transform).
  get plateRects() { return state.parts.map((p) => { const o = p.mesh; if (!o) return null; o.updateMatrixWorld(); const e = o.matrixWorld.elements, P = p.m.pos; const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity]; for (let i = 0; i < P.length; i += 3) { for (let k = 0; k < 3; k++) { const v = e[k] * P[i] + e[4 + k] * P[i + 1] + e[8 + k] * P[i + 2] + e[12 + k]; if (v < mn[k]) mn[k] = v; if (v > mx[k]) mx[k] = v; } } return { n: p.name, min: mn.map((v) => +v.toFixed(1)), max: mx.map((v) => +v.toFixed(1)) }; }); },
  get plateLay() { const l = currentPlateLayout(); return { plates: l.plates, gap: plateGap }; },
  get xf() { return { gizmo: !!(xfm.tc && xfm.tc.getHelper().visible), idx: xfm.idx, q: xfm.q.toArray(), pending: xfPending(), markTri: xfm.mark ? xfm.mark.geometry.getAttribute("position").count / 3 : 0 }; },
  xfRot(a, d) { xfRot(a, d); },
  xfMoveBy(x, y, z) { xfm.t.set(x, y, z); applyExplode(); xfInfo(); },
  get partInfo2() { return state.parts.map((p) => [p.name, Math.round(p.m.volume()), p.m.numTri(), p.hi ? hiArrays(p).tri.length / 3 : 0]); },
  selBorder(k) { const p = state.parts[reg.partIdx], T = p && p.topo; if (!T || !reg.sel) return []; const out = []; for (let f = 0; f < T.nT && out.length < 20000; f++) if (!reg.sel[f]) { for (let j = 0; j < 3; j++) { const g = T.nbr[f * 3 + j]; if (g >= 0 && reg.sel[g]) { out.push(f); break; } } } const r = []; for (let i = 0; i < k && out.length; i++) r.push(out[Math.floor((i * 7919 + 17) % out.length)]); return r; },
  selInner(k) { const p = state.parts[reg.partIdx], T = p && p.topo; if (!T || !reg.sel) return []; const out = []; for (let f = 0; f < T.nT; f++) if (reg.sel[f]) out.push(f); const r = []; for (let i = 0; i < k && out.length; i++) r.push(out[Math.floor((i * 104729 + 31) % out.length)]); return r; },
  // Test helper: stub bodies drawn in the preview (solid in the glass view) and whether the glass view is on
  get stubPreview() { const o = previewGroup.children.filter((c) => c.userData.stubBody); return { bodies: o.length, solid: o.filter((c) => c.renderOrder === 20).length, tris: o.reduce((n, c) => n + c.geometry.getAttribute('position').count / 3, 0) }; },
  get regOps() { return reg.ops.map((o) => `${o.kind}:${o.op}:${o.tol ?? ''}`); },
  compVols(i) { return hiManifold(state.parts[i]).decompose().map((x) => ({ v: +x.volume().toFixed(4), t: x.numTri(), d: +Math.hypot(...C.bbox(x).size).toFixed(2) })); },
  insideCheck(n) { const part = cur(); const b = C.bbox(part.m); let bad = 0, ins = 0; const t0 = performance.now(); insideGrid(part); const tb = performance.now() - t0; let tg = 0, tr = 0;
    for (let k = 0; k < n; k++) { const q = b.min.map((x, i) => x + b.size[i] * Math.random()); let t = performance.now(); const a = pointInside(part, q); tg += performance.now() - t; t = performance.now();
      const obj = part.pick || part.mesh; const side = obj.material.side; obj.material.side = THREE.DoubleSide; insideRay.set(new THREE.Vector3(...q).add(part.mesh.position), new THREE.Vector3(0.0123, 0.0071, 1).normalize()); const c = insideRay.intersectObject(obj, false).length % 2 === 1; obj.material.side = side; tr += performance.now() - t;
      if (a !== c) bad++; if (a) ins++; }
    return { bad, ins, n, buildMs: Math.round(tb), gridMs: +(tg / n).toFixed(2), rayMs: +(tr / n).toFixed(2) }; },
  get paints() { return state.parts.map((p) => { if (!p.paint) return 0; let n = 0; for (const v of p.paint) if (v) n++; return n; }); },
  get overlays() { return state.parts.map((p) => p.mesh ? p.mesh.children.length : -1); },
  get nTproxy() { return topoOf(cur()).nT; },
  get seeds() { return reg.seeds.map((s) => ({ face: s.face, label: s.label })); },
  get parts() { return state.parts.map((p) => ({ name: p.name, tri: p.m.numTri(), vol: p.m.volume(), hiTri: p.hi ? partTriCount(p) : 0, hiVol: p.hi ? hiManifold(p).volume() : null, pull: p.pull || 0, shown: p.mesh ? p.mesh.position.toArray().map((v) => +v.toFixed(2)) : null, comps: hiManifold(p).decompose().map((x) => Math.round(x.volume())), bbox: C.bbox(p.m) })); },
  overlapInfo(i, j) { const A = hiManifold(state.parts[i]), B = hiManifold(state.parts[j]); const I = A.intersect(B); const r = { a: A.volume(), aStat: A.status(), b: B.volume(), bStat: B.status(), aGenus: A.genus(), bGenus: B.genus(), comps: I.decompose().map((x) => +x.volume().toFixed(1)).sort((x, y) => x - y).slice(0, 12), u: A.add(B).volume() }; I.delete(); return r; },
  overlap(i, j) { const I = hiManifold(state.parts[i]).intersect(hiManifold(state.parts[j])); const v = I.volume(); I.delete(); return v; },
  get preview() { return previewGroup.children.length; },
  // Test helper: how far each previewed cap leaves the model (area mm², depth mm), null where it stays inside
  capOutside() { const part = cur(); if (!reg.plan || !part) return []; return reg.plan.caps.map((cap) => { if (cap.flushTris) return null; const r = R.capOutsideBody(reg.plan, cap); return r && { area: +r.area.toFixed(2), depth: +r.depth.toFixed(3) }; }); },
  keepOriginal() { window.__origArr = exportArrays(cur()); },
  // Test helper: centres of the selected triangles (mm, two decimals), to save a selection for a real-model test case
  get selPoints() { const p = cur(), T = topoOf(p), L = reg.lab, out = []; if (L) for (let f = 0; f < T.nT; f++) if (L[f]) for (let k = 0; k < 3; k++) out.push(Math.round(T.cen[f * 3 + k] * 100) / 100); return { refLen: T.refLen, box: C.bbox(p.m), pts: out }; },
  async outsideOriginal() { const o = window.__origArr, out = []; for (const p of state.parts) { const r = await workerCallSide({ job: 'overlap', sub: true, a: exportArrays(p), b: o }); out.push({ name: p.name, v: +r.v.toFixed(4), piece: +r.piece.toFixed(4), box: r.box }); } return out; },

  get regionLoop() { if (!reg.plan || !reg.plan.loops.length) return null; const P = reg.plan.T.pos; return reg.plan.loops[0].map((v) => [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]]); },
  // Test helper: distance of the separation line from the straight strokes of the path tool (max, median, count)
  get pathDev() {
    if (!reg.plan) return null; const P = reg.plan.T.pos, ds = [];
    const planes = []; for (const o of reg.ops) if (o.kind === 'lasso' && Array.isArray(o.straight)) o.pts.forEach((a, i) => { const b = o.pts[(i + 1) % o.pts.length], n = o.straight[i]; if (n) planes.push({ a, ab: [b[0] - a[0], b[1] - a[1], b[2] - a[2]], n }); });
    if (!planes.length) return null;
    for (const loop of reg.plan.loops) for (const v of loop) {
      let bd = Infinity;
      for (const pl of planes) { const ap = [P[v * 3] - pl.a[0], P[v * 3 + 1] - pl.a[1], P[v * 3 + 2] - pl.a[2]], L2 = pl.ab[0] ** 2 + pl.ab[1] ** 2 + pl.ab[2] ** 2, t = (ap[0] * pl.ab[0] + ap[1] * pl.ab[1] + ap[2] * pl.ab[2]) / L2; if (t < -0.02 || t > 1.02) continue; bd = Math.min(bd, Math.abs(ap[0] * pl.n[0] + ap[1] * pl.n[1] + ap[2] * pl.n[2])); }
      if (isFinite(bd)) ds.push(bd);
    }
    ds.sort((x, y) => x - y);
    return { max: ds[ds.length - 1], med: ds[ds.length >> 1], p90: ds[Math.floor(ds.length * 0.9)], big: ds.filter((d) => d > 0.01).length, n: ds.length, refLen: topoOf(cur()).refLen };
  },
  lassoAdd(p) { const part = cur(); lassoClick(state.parts.indexOf(part), { point: new THREE.Vector3(...p).add(part.mesh.position), faceIndex: -1 }, { clientX: -1e4, clientY: -1e4 }); },
  lassoClose() { return lassoClose(); },
  // Test helpers: magic wand selection to paths, and the converted paths (anchors and strokes per path)
  wandToPath() { return convertToPath(); },
  get pathPreview() { return pathPreviewState(); },
  get pathLines() { return pathPreviewLines(); },
  get pathOff() { return pathPreviewOffOriginal(); },
  get wandPaths() { return reg.ops.filter((o) => o.meta).map((o) => ({ op: o.op, anchors: o.meta.filter((m) => m & 1).length, strokes: o.pts.length, sharp: o.meta.filter((m) => m & 2).length, hand: o.meta.filter((m) => m & 4).length })); },
  wandPathPts(i) { const o = reg.ops.filter((x) => x.meta)[i]; return o ? o.pts : null; },
  get wandPathActive() { return { opRef: reg.lasso.opRef, anchors: reg.lasso.pts.filter((q) => q.anchor).map((q) => q.p), pts: reg.lasso.pts.map((q) => ({ p: q.p, a: !!q.anchor, h: !!q.hand })), tool: reg.tool, wandPath: !!reg.wandPath, sel: reg.lab ? reg.lab.reduce((s, x) => s + x, 0) : 0 }; },
  hitPoint(x, y) { const h = hitAt({ clientX: x, clientY: y }); return h ? { p: h.point.toArray(), face: h.faceIndex } : null; },
  get caps() { return reg.plan ? reg.plan.caps.map((c, i) => ({ center: c.center, manual: manualFor(c) ? manualFor(c).pts.length : null })) : []; },
  get planeOff() { return planeOffset(); },
  // Test helpers for the path tool's see-through view: switched on, layers under a screen point (last pick), the point
  // chosen there (part coordinates) and the part's glass state
  // Test helper: opacity of the middle pixel of a fresh frame (0 = background only)
  get centerAlpha() { renderer.render(scene, camera); const gl = renderer.getContext(), px = new Uint8Array(4); gl.readPixels(gl.drawingBufferWidth >> 1, gl.drawingBufferHeight >> 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); return px[3]; },
  get clipping() { return { near: camera.near, far: camera.far, dist: camera.position.distanceTo(controls.target) }; },
  get pathGlass() { return pathGlassWanted(); },
  glassPick(x, y) { const h = glassHit({ clientX: x, clientY: y }); return h ? { p: h.point.clone().sub(cur().mesh.position).toArray(), ...pickState() } : null; },
  get lassoPts() { return reg.lasso.pts.map((q) => q.p); },
  get joint() { return { a: joint.a, b: joint.b, n: joint.cap ? joint.cap.normal.slice() : null, area: joint.cap ? Math.round(joint.cap.area) : 0, pins: joint.pins.map((q) => ({ p: q.p.map((x) => +x.toFixed(2)), bad: q.bad, tilt: q.tilt, rot: q.rot || 0 })), sel: joint.sel, seams: joint.seams.length, info: $('jointInfo').textContent, stat: $('jointStat').textContent }; },
  jointPinScreen(i) { const q = joint.pins[i]; const v = new THREE.Vector3(...q.p).add(state.parts[joint.a].mesh.position).project(camera); const r = renderer.domElement.getBoundingClientRect(); return [r.left + (v.x + 1) / 2 * r.width, r.top + (1 - v.y) / 2 * r.height]; },
  builtPinScreen(i, r0 = 0) { const q = builtRecs(joint.a, joint.b)[r0].pins[i]; const v = new THREE.Vector3(...q.p).add(state.parts[joint.a].mesh.position).project(camera); const r = renderer.domElement.getBoundingClientRect(); return [r.left + (v.x + 1) / 2 * r.width, r.top + (1 - v.y) / 2 * r.height]; },
  jointEdgeScreen(i = 0, f = 0.97) { const c = joint.cap, e = c.edges[Math.floor(i * c.edges.length) % c.edges.length][0]; const q = e.map((x, k) => c.center[k] + (x - c.center[k]) * f); const v = new THREE.Vector3(...q).add(state.parts[joint.a].mesh.position).project(camera); const r = renderer.domElement.getBoundingClientRect(); return [r.left + (v.x + 1) / 2 * r.width, r.top + (1 - v.y) / 2 * r.height]; },
  // Test helper: look at the cut face from behind, through the part itself
  jointViewThrough() { const A = state.parts[joint.a], c = joint.cap; A.mesh.updateMatrixWorld(); const C0 = A.mesh.localToWorld(new THREE.Vector3(...c.center)), n = new THREE.Vector3(...c.normal).applyQuaternion(A.mesh.quaternion); const d = camera.position.distanceTo(controls.target); camera.position.copy(C0).addScaledVector(n, -d); controls.target.copy(C0); camera.updateProjectionMatrix(); controls.update(); camera.updateMatrixWorld(); },
  jointCapScreen(f) { const c = joint.cap; const v = new THREE.Vector3(...c.center).add(state.parts[joint.a].mesh.position).project(camera); const r = renderer.domElement.getBoundingClientRect(); return [r.left + (v.x + 1) / 2 * r.width, r.top + (1 - v.y) / 2 * r.height]; },
  contactDebug() { const out = []; state.parts.forEach((A, i) => state.parts.forEach((B, j) => { if (i === j) return; const t0 = performance.now(); const aa = hiArrays(A) || partLoArrays(A), ab = hiArrays(B) || partLoArrays(B); const t1 = performance.now(); const f = J.findContact(aa, ab); out.push({ i, j, nt: B.m.numTri(), st: String(B.m.status()), arrLen: (B._arr ? B._arr.tri.length : -1), ta: aa.tri.length / 3, tb: ab.tri.length / 3, hiA: !!A.hi, hiB: !!B.hi, faces: f.length, arrMs: Math.round(t1 - t0), ms: Math.round(performance.now() - t1) }); })); return out; },
  get jointCropReady() { return !!(joint.cap && joint.cap.crop && joint.cap.crop.ready); },
  jointHiCheck() { const co = jointConn(); const A = state.parts[joint.a], B = state.parts[joint.b]; return C.jointOutside(hiManifold(A), hiManifold(B), jointPinsFull(co), { ...co, margin: 0.05 }).map((r) => ({ out: +r.out.toFixed(2), wall: +r.wall.toFixed(2) })); },
  jointLoCheck() { const co = jointConn(); const A = state.parts[joint.a], B = state.parts[joint.b]; return C.jointOutside(realManifold(A.m), realManifold(B.m), jointPinsFull(co), co).map((r) => ({ out: +r.out.toFixed(2), wall: +r.wall.toFixed(2) })); },
  get jprof() { return jprof; },
  get partPos() { return state.parts.map((p) => p.mesh ? [p.mesh.position.x, p.mesh.position.y, p.mesh.position.z].map((x) => +x.toFixed(1)) : null); },
  partScreen(i) { const p = state.parts[i]; const v = new THREE.Vector3(...p.center).add(p.mesh.position).project(camera); const r = renderer.domElement.getBoundingClientRect(); return [r.left + (v.x + 1) / 2 * r.width, r.top + (1 - v.y) / 2 * r.height]; },
  get visibleParts() { return state.parts.filter((p) => p.mesh && p.mesh.visible).length; },
  get paintedParts() { return state.parts.filter((p) => p.paint && p.paint.some((v) => v > 0)).length; },
  get partVols() { return state.parts.map((p) => +p.m.volume().toFixed(1)); },
  hitAny(x, y) { return !!hitAt({ clientX: x, clientY: y }); },
  get cursorVisible() { return brushCursor.visible; },
  hitDist(x, y) { const h = hitAt({ clientX: x, clientY: y }); if (!h) return null; const part = cur(); const P = h.point.clone().sub(part.mesh.position); const q = reg.lasso.pts.map((t) => Math.hypot(t.p[0] - P.x, t.p[1] - P.y, t.p[2] - P.z)); return Math.min(...q); },
  get lasso() { return { n: reg.lasso.pts.length, closed: reg.lasso.closed, segs: reg.lasso.segs.map((s) => s ? s.length : 0) }; },
  autosaveNow(f) { return autosaveNow(!!f); },
  autosaveList() { return asList().then((a) => a.map((x) => ({ model: x.model, bytes: x.bytes, saved: x.saved }))); },
  get autosaveMs() { return window.__autosaveMs; },
  async autosaveLoad() { const x = (await asList()).sort((a, b) => b.saved - a.saved)[0]; await loadProject({ name: 'zwischenstand.schnittwerk', arrayBuffer: async () => x.data.buffer.slice(x.data.byteOffset, x.data.byteOffset + x.data.byteLength) }); },
  keepLab() { window.__labKeep = reg.lab ? Uint8Array.from(reg.lab) : null; },
  get labKept() { const a = window.__labKeep, b = reg.lab; if (!a || !b) return null; let n = 0, k = 0; for (let f = 0; f < a.length; f++) if (a[f]) { n++; if (b[f]) k++; } return { before: n, kept: k }; },
  get selStats() { if (!reg.sel || !reg.lab) return null; let s = 0, l = 0, lost = 0; for (let f = 0; f < reg.sel.length; f++) { s += reg.sel[f]; l += reg.lab[f]; if (reg.sel[f] && !reg.lab[f]) lost++; } return { sel: s, lab: l, lost, caps: reg.plan ? reg.plan.caps.length : 0 }; },
  setContour(pts, closed) { state.pts = pts.map((q) => q.slice()); $('closed').checked = !!closed; contourChanged(); },
  get contourState() { return { pts: state.pts.map((q) => q.slice()), closed: $('closed').checked, view: state.view, sel: $('view').value, following: contourFollowing(), restore: !$('contourRestore').hidden, px: xf ? state.pts.map((q) => xf.toPx(q)) : null }; },
  contourPx(mm) { return xf ? xf.toPx(mm) : null; },
  orbitStep(a) { const o = controls.target, p = camera.position.clone().sub(o); p.applyAxisAngle(new THREE.Vector3(0, 0, 1), a); camera.position.copy(o).add(p); controls.update(); },
  camState() { return { pos: camera.position.toArray(), target: controls.target.toArray() }; },
  cameraDir(d) { const o = controls.target, D = camera.position.distanceTo(o), v = new THREE.Vector3(...d).normalize(); camera.position.copy(o).addScaledVector(v, D); controls.update(); },
  get contourShadeCover() { return contourShadeCover(); },
  cameraBack() { camera.updateMatrixWorld(); const e = camera.matrixWorld.elements, l = Math.hypot(e[8], e[9], e[10]); return [e[8] / l, e[9] / l, e[10] / l]; },
  get contourDepth() { return contourDepth(); },
  get contourExtHit() { return contourExtHit; },
  // vertices of part i in the frame of the drawing view (u, v), every k-th
  partW(i) { const V = C.viewFrame(state.view), P = state.parts[i].m.pos; let lo = Infinity, hi = -Infinity; for (let j = 0; j < P.length; j += 3) { const w = V.w[0] * P[j] + V.w[1] * P[j + 1] + V.w[2] * P[j + 2]; lo = Math.min(lo, w); hi = Math.max(hi, w); } return [lo, hi]; },
  partUV(i, k = 7) { const V = C.viewFrame(state.view), P = state.parts[i].m.pos, out = []; for (let j = 0; j < P.length; j += 3 * k) out.push([V.u[0] * P[j] + V.u[1] * P[j + 1] + V.u[2] * P[j + 2], V.v[0] * P[j] + V.v[1] * P[j + 1] + V.v[2] * P[j + 2]]); return out; },
  get contourPreviewUV() { const V = C.viewFrame(state.view), out = []; for (const o of previewGroup.children) if (o.userData.contourTool && o.isMesh) { const a = o.geometry.getAttribute('position'); for (let j = 0; j < a.count; j++) out.push([V.u[0] * a.getX(j) + V.u[1] * a.getY(j) + V.u[2] * a.getZ(j), V.v[0] * a.getX(j) + V.v[1] * a.getY(j) + V.v[2] * a.getZ(j)]); } return out; },
  toScreenWorld(p) { const v = new THREE.Vector3(...p).project(camera), r = renderer.domElement.getBoundingClientRect(); return [r.left + (v.x + 1) / 2 * r.width, r.top + (1 - v.y) / 2 * r.height]; },
  toScreen(p) {
    const v = new THREE.Vector3(...p).add(cur().mesh.position).project(camera);
    const r = renderer.domElement.getBoundingClientRect();
    return [r.left + (v.x + 1) / 2 * r.width, r.top + (1 - v.y) / 2 * r.height];
  },
};
