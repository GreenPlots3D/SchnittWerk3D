// Background import: read the file, weld the mesh, check it and simplify if needed, without freezing the UI.
import Module from 'manifold-3d';
import * as C from './core.js';
import * as R from './region.js';
import { measureCut } from './cutcheck.js';
import * as J from './joints.js';
import { zipSync, unzipSync } from 'three/addons/libs/fflate.module.js';
import { zipTooLarge } from './ziplimit.js';
import { creasedNormals } from './normals.js';
import { Font } from 'three/addons/loaders/FontLoader.js';
import fontData from './textfont.json';
import * as F from './fittest.js';
import * as K from './chop.js';
import * as B from './bedpose.js';
import { jointLocal, jointRemoveLocal, initLocalJoint, LocalMiss } from './localjoint.js';
import { clipToBox } from './boxclip.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { parse3MF } from './threemf.js';
import { tl, tlNum } from './i18n.js';

let W = null;
let quiet = false; // background preview: no status messages
const say = (msg) => { if (!quiet) postMessage({ type: 'progress', msg }); };

const fromArrays = (a) => new W.Manifold(new W.Mesh({ numProp: 3, vertProperties: a.pos, triVerts: a.tri }));
function toArrays(m) {
  const fm = m.getMesh(); const np = fm.numProp, vp = fm.vertProperties;
  const pos = new Float32Array(vp.length / np * 3);
  for (let i = 0, j = 0; i < vp.length; i += np, j += 3) { pos[j] = vp[i]; pos[j + 1] = vp[i + 1]; pos[j + 2] = vp[i + 2]; }
  return { pos, tri: new Uint32Array(fm.triVerts) };
}

// Transfer a selection from the working mesh to the original (magic wand, brush, lasso), for cutting and
// colouring
// Largest distance of (sampled) points of a loop on the original from the polyline of a line traced on the working mesh
function loopOffTrace(M, loop, trace) {
  const n = trace.length, step = Math.max(1, Math.floor(loop.length / 200)); let worst = 0;
  for (let k = 0; k < loop.length; k += step) {
    const v = loop[k], x = M.pos[v * 3], y = M.pos[v * 3 + 1], z = M.pos[v * 3 + 2]; let best = Infinity;
    for (let i = 0; i < n; i++) {
      const a = trace[i], b = trace[(i + 1) % n], abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2], l2 = abx * abx + aby * aby + abz * abz || 1e-30;
      const t = Math.max(0, Math.min(1, ((x - a[0]) * abx + (y - a[1]) * aby + (z - a[2]) * abz) / l2));
      const d = Math.hypot(x - a[0] - abx * t, y - a[1] - aby * t, z - a[2] - abz * t); if (d < best) best = d;
    }
    if (best > worst) worst = best;
  }
  return worst;
}
let lineMode = null; // how the lines of the path tool were laid on the original in the last selection: exact or snapped
let splitRough = 0, offTrace = 0; // offTrace: how far the exact lines lie from the lines traced on the working mesh (in its edge lengths) // strokes of the last exact split that had to follow triangle edges
function fineLabels(d, split) {
  const T = R.buildTopo({ numProp: 3, vertProperties: d.lo.pos, triVerts: d.lo.tri });
  let H = R.buildTopo({ numProp: 3, vertProperties: d.hi.pos, triVerts: d.hi.tri });
  // Lines of the path tool: split the triangles of the original along the strokes first, so the line is made of
  // real edges and the cut follows it exactly
  const lassos0 = d.lassos || [], pathOps = lassos0.filter((L) => Array.isArray(L.straight));
  let pathLoops = null;
  if (split) splitRough = 0;
  if (split && pathOps.length) {
    say(tl('Trenne die Dreiecke entlang des Pfads …'));
    try {
      const sp = R.splitAlongPaths(H, pathOps.map((L) => ({ pts: L.pts, nrm: L.straight })));
      splitRough = (sp && sp.rough) || 0;
      // a line that had to follow triangle edges somewhere, or a split that left an open edge, is laid onto the
      // original the usual way instead
      if (sp && !sp.rough) {
        const H2 = R.buildTopo({ numProp: 3, vertProperties: sp.pos, triVerts: sp.tri });
        const open = (M) => { for (let i = 0; i < M.nT * 3; i++) if (M.nbr[i] < 0) return true; return false; };
        if (!open(H2) || open(H)) {
          // the exact line must lie where the line traced on the working mesh lies: a stroke whose section took another
          // branch of the surface would otherwise cut somewhere else
          let worst = 0;
          pathOps.forEach((L, i) => { const tr = L.line; if (tr && tr.length > 2) worst = Math.max(worst, loopOffTrace(H2, sp.loops[i], tr)); });
          offTrace = worst / T.refLen;
          if (worst <= 2.5 * T.refLen) { H = H2; pathLoops = new Map(pathOps.map((L, k) => [L, sp.loops[k]])); }
        }
      }
    } catch (e) { pathLoops = null; }
  }
  let hl = R.transferLabels(T, d.lab, H);
  H.refHOverride = d.refH;
  // Magic wand/brush parts: move the boundary into the crease on the original. Lasso lines: snap again between
  // the same points on the original (only within a tube around the coarse line) and take them over as they are.
  const lassos = d.lassos || [];
  const snapBrush = !d.brushExact && d.refine !== false && (d.brushes || []).length > 0;
  if (snapBrush) { /* brush + snapping: transfer everything first, then move it into the crease once (below) */ }
  else if (!d.onlyLasso) {
    if (d.refine !== false) { say(tl('Lege die Trennlinie im Original in die Kehle …')); const pre = hl; hl = R.refineBoundary(H, hl, { band: d.band, follow: d.follow }); R.protectComponents(H, pre, hl); if (d.openR) R.openLabels(H, hl, d.openR); }
  } else hl = new Uint8Array(H.nT);
  if (lassos.length) say(tl('Lege die Lasso-Linie ins Original …'));
  // Brush strokes: take them over exactly as painted (no snapping to creases). Where the selection also has
  // magic wand parts, the transferred coarse selection still carries the brush as whole working-mesh triangles
  // (teeth along its edge): within reach of the strokes only the magic wand part counts, then the strokes are
  // painted again on the original.
  if (d.wandLab && (d.brushes || []).length) {
    const wf = R.transferLabels(T, d.wandLab, H), reach = new Uint8Array(T.nT), erase = new Uint8Array(T.nT);
    for (const Bs of d.brushes) for (const f of Bs.faces) { const into = Bs.op === 'sub' ? erase : reach; into[f] = 1; for (let k = 0; k < 3; k++) { const g2 = T.nbr[f * 3 + k]; if (g2 >= 0) into[g2] = 1; } }
    const mr = R.transferLabels(T, reach, H), me = R.transferLabels(T, erase, H);
    for (let f = 0; f < H.nT; f++) if (mr[f] || me[f]) hl[f] = wf[f] && (hl[f] || me[f]) ? 1 : 0;
  }
  // Cutting: split the triangles of the original along the round edges of the strokes, so the cut follows the
  // brush exactly instead of the triangles of the original (path lines keep their own split vertices)
  const exact = split && !pathLoops && (d.brushes || []).some((Bs) => Bs.stamps && Bs.stamps.length && Bs.r > 0);
  let exactDone = false;
  if (exact) {
    say(tl('Teile die Dreiecke am Pinselrand …'));
    try {
      const zone = new Uint8Array(H.nT), strokes = [];
      for (const Bs of d.brushes) {
        if (!(Bs.stamps && Bs.stamps.length && Bs.r > 0)) continue;
        const dil = R.faceRing(T, [Bs.faces]);
        const mask = R.transferLabels(T, dil, H); for (let f = 0; f < H.nT; f++) if (mask[f]) zone[f] = 1;
        strokes.push({ f: R.strokeField(Bs.stamps, Bs.r, 3 * (H.refLen || 1) + Bs.r), mask, sub: Bs.op === 'sub' });
      }
      const r0 = Math.min(...d.brushes.filter((Bs) => Bs.r > 0).map((Bs) => Bs.r));
      const hl0 = Math.max((H.refLen || 1) / 8, Math.min(r0 * 0.4, H.refLen || 1));
      const sp = R.splitAlongStrokes(H, zone, strokes, { h: hl0, full: true, maxTris: H.nT + 6e6 });
      const pos = new Float64Array(H.pos.length + sp.newPos.length); pos.set(H.pos); pos.set(sp.newPos, H.pos.length);
      const lab2 = R.strokeLabels(sp, hl, strokes);
      H = R.buildTopo({ numProp: 3, vertProperties: pos, triVerts: sp.tri }); H.refHOverride = d.refH;
      hl = lab2; exactDone = true;
    } catch (e) { console.warn('exact brush edge failed', e); }
  }
  for (const Bs of exactDone ? [] : d.brushes || []) {
    const labS = new Uint8Array(T.nT); for (const f of Bs.faces) labS[f] = 1;
    let m = R.transferLabels(T, labS, H);
    // real brush path instead of coarse triangles: smooth edge on the original
    if (Bs.stamps && Bs.stamps.length && Bs.r > 0) { try {
      // only where the brush was on the working mesh (measured along the surface), plus a ring of border
      const dil = Uint8Array.from(labS); for (const f of Bs.faces) for (let k = 0; k < 3; k++) { const g2 = T.nbr[f * 3 + k]; if (g2 >= 0) dil[g2] = 1; }
      const mask = R.transferLabels(T, dil, H);
      const g = R.brushOnFine(H, Bs.stamps, Bs.r, m, mask); let n = 0; for (let f = 0; f < H.nT; f++) n += g[f]; if (n > 0) m = g; } catch (e) { /* keep the coarse transfer */ } }
    for (let f = 0; f < H.nT; f++) if (m[f]) hl[f] = Bs.op === 'sub' ? 0 : 1;
  }
  if (snapBrush) {
    say(tl('Lege den Pinselrand im Original in die Kehle …'));
    const pre = R.fillHoles(H, hl, 0.05); hl = R.refineBoundary(H, pre, { band: Math.max(d.band || 0, d.brushBand || 0), follow: d.follow }); R.protectComponents(H, pre, hl);
  }
  const traces = new Map(), laid = new Map(); // laid: the line of each path as it lies on the original
  for (const L of lassos) {
    const labS = new Uint8Array(T.nT); for (const f of L.faces) labS[f] = 1;
    const pref = R.transferLabels(T, labS, H);
    let fine = null;
    if (pathLoops && pathLoops.has(L)) {
      // lines of a band are borders together (one line alone may not divide the surface)
      const band = L.grp >= 0 ? pathOps.filter((x) => x !== L && x.grp === L.grp).map((x) => pathLoops.get(x)) : null;
      const lab = R.regionFromLoop(H, pathLoops.get(L), pref, band);
      // a loop that does not close on the original (e.g. a stretch that had to follow triangle edges) can give
      // the wrong side or nothing: then the line is laid onto the original the usual way
      if (lab && R.labelOverlap(H, lab, pref) > 0.5) fine = { lab };
      else return fineLabels(d, false);
    }
    if (!fine) try { fine = R.lassoOnFine(H, L.pts, L.line, L.tube, pref, !!L.free, L.straight || false); } catch (e) { fine = null; }
    // One line of a band does not divide the surface alone (the others border the same part): the side is then taken
    // between all its lines, traced on the original, instead of falling back to the coarse triangles of the working mesh
    if (fine && !fine.lab && L.grp >= 0 && Array.isArray(L.straight)) {
      try {
        const others = lassos.filter((x) => x !== L && x.grp === L.grp && Array.isArray(x.straight)).map((x) => { if (!traces.has(x)) traces.set(x, R.lassoOnFine(H, x.pts, x.line, x.tube, null, !!x.free, x.straight).loop); return traces.get(x); });
        const lab = R.regionFromLoop(H, fine.loop, pref, others);
        if (lab && R.labelOverlap(H, lab, pref) > 0.5) fine = { ...fine, lab };
      } catch (e) { /* keep the coarse transfer */ }
    }
    if (Array.isArray(L.straight)) laid.set(L, pathLoops && pathLoops.has(L) ? pathLoops.get(L) : fine && fine.loop ? fine.loop : null);
    const src = fine && fine.lab ? fine.lab : pref;
    for (let f = 0; f < H.nT; f++) if (src[f]) hl[f] = L.op === 'sub' ? 0 : 1;
  }
  // Fill missed spots inside the selection and drop torn-off mini islands: no loose slivers
  hl = R.dropSpecks(H, R.fillHoles(H, hl, 0.05), 0.02);
  lineMode = pathOps.length ? (pathLoops ? 'exact' : 'snapped') : null;
  return { T, H, hl, laid, rough: splitRough, mode: lineMode };
}

// Preview of a path selection as the cut will make it: the same transfer to the original (fineLabels), then only the
// coloured triangles and the lines are sent back. Runs in the background; a newer edit ends this worker.
function hiPreviewJob(d) {
  const t0 = performance.now(), keepMode = lineMode;
  quiet = true;
  let r;
  try { r = fineLabels(d, true); } finally { quiet = false; lineMode = keepMode; }
  const { H, hl, laid } = r;
  const lines = (d.lassos || []).filter((L) => Array.isArray(L.straight)).map((L) => laid.get(L));
  if (!lines.length || lines.some((l) => !l || l.length < 2)) { postMessage({ type: 'done', none: true, mode: r.mode }); return; }
  const nV = H.pos.length / 3;
  const vn = new Float32Array(nV * 3);
  let nb = 0;
  for (let f = 0; f < H.nT; f++) {
    if (!hl[f]) continue;
    nb++;
    const a = H.area[f];
    for (let k = 0; k < 3; k++) { const v = H.tri[f * 3 + k]; for (let j = 0; j < 3; j++) vn[v * 3 + j] += H.nrm[f * 3 + j] * a; }
  }
  const map = new Int32Array(nV).fill(-1), pos = new Float32Array(nb * 9), nrm = new Float32Array(nb * 9), idx = new Uint32Array(nb * 3);
  let nu = 0, q = 0;
  for (let f = 0; f < H.nT; f++) {
    if (!hl[f]) continue;
    for (let k = 0; k < 3; k++) {
      const v = H.tri[f * 3 + k];
      if (map[v] < 0) {
        map[v] = nu; const l = Math.hypot(vn[v * 3], vn[v * 3 + 1], vn[v * 3 + 2]) || 1;
        for (let j = 0; j < 3; j++) { pos[nu * 3 + j] = H.pos[v * 3 + j]; nrm[nu * 3 + j] = vn[v * 3 + j] / l; }
        nu++;
      }
      idx[q++] = map[v];
    }
  }
  const pa = pos.slice(0, nu * 3), na = nrm.slice(0, nu * 3);
  const ln = lines.map((l) => { const a = new Float32Array(l.length * 3); l.forEach((v, i) => { for (let j = 0; j < 3; j++) a[i * 3 + j] = H.pos[v * 3 + j]; }); return a; });
  postMessage({ type: 'done', pos: pa, nrm: na, idx, lines: ln, rough: r.rough, mode: r.mode, tris: nb, ms: Math.round(performance.now() - t0) }, [pa.buffer, na.buffer, idx.buffer, ...ln.map((a) => a.buffer)]);
}

// Colouring: determine the selection on the original and return it as a mask
function paintJob(d) {
  say(tl('Übertrage die Auswahl auf das Original …'));
  const { hl } = fineLabels(d);
  postMessage({ type: 'done', lab: hl }, [hl.buffer]);
}

// Cuts on the full-resolution original, so the window stays responsive
let regionLo = null;
function cutJob(d) {
  let devLines = null; // the lines the cut edge is measured against (default: the drawn lines as sent)
  regionLo = null;
  const t0 = performance.now();
  const { kind, conn } = d;
  let res, body = null;
  if (kind === 'xform') { xformJob(d, t0); return; }
  if (kind === 'region' && d.plan) {
    // Without an original: execute exactly the separation line shown in the window on the working mesh
    say(tl('Schneide entlang der Trennlinie …'));
    const T = R.buildTopo({ numProp: 3, vertProperties: d.hi.pos, triVerts: d.hi.tri });
    const plan = { ...d.plan, T: d.plan.pos ? Object.assign({}, T, { pos: d.plan.pos }) : T };
    res = R.executeRegionCut({ pos: d.hi.pos, tri: d.hi.tri }, T, plan, d.caps.map((c) => c.opt), conn, { cutBefore: d.cutBefore });
  } else if (kind === 'region') {
    say(tl('Übertrage die Auswahl auf das Original …'));
    // The working mesh serves as the body for wall checks; it only becomes a Manifold where a check needs it
    const check = { pos: d.lo.pos, tri: d.lo.tri };
    const { T: TL, H, hl, laid, mode } = fineLabels(d, true);
    // Lines laid exactly on the original are what the cut edge has to follow; measured against the straight chords of
    // the points they would be off wherever the stroke runs over a curved surface
    if (mode === 'exact') devLines = (d.lassos || []).map((L) => { const lp = laid.get(L); if (!lp) return L; const pts = Array.from(lp, (v) => [H.pos[v * 3], H.pos[v * 3 + 1], H.pos[v * 3 + 2]]); return { ...L, pts, line: pts, straight: false }; });
    regionLo = { T: TL, check };
    // On the original the strokes are already painted with their round edge (brushOnFine); the triangle lists of
    // the strokes belong to the working mesh
    // lines laid exactly on the original already run along the strokes: snapping the edge to the stroke planes again
    // would only pull it off the line where strokes meet
    const plan = R.planRegionCutSafe(H, hl, { ...(d.line || {}), ...(lineMode === 'exact' ? { exactLine: true } : {}), brushes: null, preview: false });
    const opts = plan.caps.map((hc) => {
      let bi = 0, bd = Infinity;
      d.caps.forEach((c, i) => { const dd = Math.hypot(c.center[0] - hc.center[0], c.center[1] - hc.center[1], c.center[2] - hc.center[2]); if (dd < bd) { bd = dd; bi = i; } });
      return d.caps[bi] ? d.caps[bi].opt : { type: 'flat' };
    });
    say(tl('Schneide das Original und baue Zapfen und Verbinder ein …'));
    res = R.executeRegionCut(check, H, plan, opts, conn, { cutBefore: d.cutBefore });
  } else {
    say(tl('Lade das Original in voller Auflösung …'));
    body = fromArrays(d.hi);
    say(tl('Schneide das Original …'));
    if (kind === 'plane') res = C.cutPlane(body, d.normal, d.offset, conn);
    else if (kind === 'contour') res = C.cutContour(body, d.view, d.pts, d.closed, d.gap, conn, contourLim(d));
    else if (kind === 'pick') {
      const cand = C.makeCandidate(body, { normal: d.normal, point: d.point, seed: d.seed });
      if (!cand) throw new Error(tl('Der Schnitt ließ sich am Original nicht ausführen. Den Vorschlag etwas verschieben.'));
      res = C.applySuggestion(body, cand, conn); C.freeSuggestion(cand);
    } else if (kind === 'auto') res = C.autoSplit(body, d.bv, conn, d.margin);
    else if (kind === 'chop') res = K.executeChop(body, d.steps, conn, (i, n) => say(tl('Schneide das Original: Schnitt {i} von {n} …', { i: i + 1, n })));
    else throw new Error(tl('Unbekannte Schnittart'));
  }
  // Cut the working mesh of the new parts here as well (without connectors) instead of in the window
  let loParts = null;
  let lrRegion = null;
  if (kind === 'region' && regionLo && d.loInWorker) {
    // Working-mesh parts (without connectors) here instead of afterwards in the window
    say(tl('Schneide das Rechennetz …'));
    try { const pl = R.planRegionCutSafe(regionLo.T, d.lab, { ...(d.line || {}), preview: false }); lrRegion = R.executeRegionCut(regionLo.check, regionLo.T, pl, pl.caps.map(() => ({ type: 'flat' })), null); } catch (e) { lrRegion = null; }
    // the working mesh is coarser and can lose a narrow fold of the selection that the cut on the original keeps:
    // then the working-mesh parts are made from the parts of the original instead
    if (lrRegion && lrRegion.parts.length === res.parts.length && !R.loKeepsSelection(regionLo.T, d.lab, lrRegion.parts[0])) { lrRegion.parts.forEach((m) => m.delete()); if (lrRegion.dowel) lrRegion.dowel.delete(); lrRegion = null; }
  }
  regionLo = null;
  if (d.lo && (kind !== 'region' || lrRegion) && kind !== 'auto' && kind !== 'chop') {
    say(tl('Schneide das Rechennetz …'));
    const lb = lrRegion ? null : fromArrays(d.lo);
    let lr = lrRegion;
    if (!lr) try {
      if (kind === 'plane') lr = C.cutPlane(lb, d.normal, d.offset, null);
      else if (kind === 'contour') lr = C.cutContour(lb, d.view, d.pts, d.closed, d.gap, null, contourLim(d));
      else if (kind === 'pick') { const k = C.makeCandidate(lb, { normal: d.normal, point: d.point, seed: d.seed }); if (k) { lr = { parts: [k.split.rest, k.split.branch] }; k.split.section.cs.delete(); } }
    } catch (e) { lr = null; }
    if (lr && lr.parts.length === res.parts.length) {
      const cen = (m) => { const b = C.bbox(m); return [0, 1, 2].map((k) => (b.min[k] + b.max[k]) / 2); };
      const lc = lr.parts.map(cen), used = new Set();
      loParts = res.parts.map((m) => { const hc = cen(m); let bi = -1, bd = Infinity; lc.forEach((c, i) => { if (used.has(i)) return; const dd = Math.hypot(c[0] - hc[0], c[1] - hc[1], c[2] - hc[2]); if (dd < bd) { bd = dd; bi = i; } }); used.add(bi); return lr.parts[bi]; });
    } else if (lr) lr.parts.forEach((m) => m.delete());
    if (lr && lr.dowel) lr.dowel.delete();
    if (lb) lb.delete();
  }
  say(tl('Bereite die Teile vor …'));
  const parts = [];
  if (d.paint) say(tl('Übertrage die Farben auf die Teile …'));
  for (const m of res.parts) {
    const hi = toArrays(m);
    const paint = d.paint ? R.transferPaint(d.hi.pos, d.hi.tri, d.paint, hi.pos, hi.tri) : null;
    // Working mesh for further editing: simplify very fine parts (auto-split only)
    let lo = null;
    if (loParts) { const lm = loParts[res.parts.indexOf(m)]; lo = toArrays(lm); lm.delete(); }
    else if (d.needLo && d.maxTri && m.numTri() > d.maxTri) { const mm = m instanceof W.Manifold ? m : fromArrays({ pos: hi.pos, tri: hi.tri }); const s = C.simplifyToBudget(mm, d.maxTri); lo = toArrays(s.m); if (s.m !== mm) s.m.delete(); if (mm !== m) mm.delete(); }
    if (m !== body) m.delete();
    // Compute display normals here (expensive on large models in the window); for every part (without an
    // original: crease angle 35°)
    const disp = creasedNormals(hi.pos, hi.tri, d.maxTri && hi.tri.length / 3 > d.maxTri ? 45 : 35);
    parts.push({ hi, lo, paint, disp });
  }
  const dowel = res.dowel ? toArrays(res.dowel) : null;
  if (res.dowel) res.dowel.delete();
  // Splitting returns one sample per dowel size
  const dowels = (res.dowelList || []).map((z) => { const a = toArrays(z.m); z.m.delete(); return { ...a, radius: z.radius, length: z.length, count: z.count }; });
  if (body) body.delete();
  const info = { offTrace, lineMode: d.kind === 'region' && (d.lassos || []).some((L) => Array.isArray(L.straight)) ? lineMode : null, restPieces: res.restPieces || 1, pins: res.pins ? res.pins.length : res.pinsTotal || 0, requested: res.requested || 0, notes: res.notes || [], stubs: res.stubs || 0, cuts: res.cuts, missing: res.missing, dowelCount: res.dowelCount, clash: res.clash || 0, blocked: res.blocked || 0, ms: Math.round(performance.now() - t0) };
  // How closely the cut edge follows the drawn lines (only where the edge is the lines alone: no stub, no insert)
  let dev = null;
  try {
    if (d.kind === 'region' && (d.lassos || []).length && !(d.brushes || []).length && parts.length > 1 && (d.caps || []).every((c) => c.opt && c.opt.type === 'flat' && !c.opt.stub && !c.opt.conn) && !(d.line && d.line.stubAt)) dev = measureCut(parts.map((p) => p.hi), devLines || d.lassos);
  } catch (e) { dev = null; }
  info.dev = dev;
  const tr = [];
  for (const p of parts) { tr.push(p.hi.pos.buffer, p.hi.tri.buffer); if (p.lo) tr.push(p.lo.pos.buffer, p.lo.tri.buffer); if (p.paint) tr.push(p.paint.buffer); if (p.disp) tr.push(p.disp.pos.buffer, p.disp.normal.buffer, p.disp.tri.buffer); }
  if (dowel) tr.push(dowel.pos.buffer, dowel.tri.buffer);
  for (const z of dowels) tr.push(z.pos.buffer, z.tri.buffer);
  if (res.conn && res.conn.autoFrom) info.conn = { radius: res.conn.radius, length: res.conn.length };
  postMessage({ type: 'done', parts, dowel, dowels, info }, [...new Set(tr)]); // without duplicates: the normals result can reuse the part's vertices
}

// Automatic split: search cut plans on the working mesh (coarse copy inside), return up to three with preview pieces
function chopPlanJob(d) {
  say(tl('Suche die beste Aufteilung auf den Bauraum …'));
  const body = fromArrays(d.lo);
  const r = K.planChop(body, { bv: d.bv, margin: d.margin, tip: d.tip, view: d.view, conn: d.conn });
  body.delete();
  const tr = [];
  for (const p of r.plans) for (const x of p.pieces) tr.push(x.pos.buffer, x.tri.buffer);
  postMessage({ type: 'done', plans: r.plans, ms: r.ms, timedOut: r.timedOut }, tr);
}

// Rotate a part: around the centre of the original, then put it back at its previous lowest height
function xformJob(d, t0) {
  say(tl('Drehe das Teil …'));
  const Rm = d.rot, hp = d.hi.pos;
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < hp.length; i += 3) for (let k = 0; k < 3; k++) { const v = hp[i + k]; if (v < mn[k]) mn[k] = v; if (v > mx[k]) mx[k] = v; }
  const c = [0, 1, 2].map((k) => (mn[k] + mx[k]) / 2);
  const rot = (P) => { const o = new Float32Array(P.length); for (let i = 0; i < P.length; i += 3) { const x = P[i] - c[0], y = P[i + 1] - c[1], z = P[i + 2] - c[2]; o[i] = Rm[0] * x + Rm[1] * y + Rm[2] * z + c[0]; o[i + 1] = Rm[3] * x + Rm[4] * y + Rm[5] * z + c[1]; o[i + 2] = Rm[6] * x + Rm[7] * y + Rm[8] * z + c[2]; } return o; };
  const hpos = rot(hp); let z1 = Infinity; for (let i = 2; i < hpos.length; i += 3) if (hpos[i] < z1) z1 = hpos[i];
  const t = d.trans || [0, 0, 0], dz = mn[2] - z1 + t[2];
  const lift = (P) => { for (let i = 0; i < P.length; i += 3) { P[i] += t[0]; P[i + 1] += t[1]; P[i + 2] += dz; } return P; };
  lift(hpos);
  const hi = { pos: hpos, tri: d.hi.tri };
  const lo = d.lo ? { pos: lift(rot(d.lo.pos)), tri: d.lo.tri } : null;
  const disp = creasedNormals(hi.pos, hi.tri, d.maxTri && hi.tri.length / 3 > d.maxTri ? 45 : 35);
  const parts = [{ hi, lo, paint: d.paint || null, disp }];
  const tr = [hi.pos.buffer, hi.tri.buffer]; if (lo) tr.push(lo.pos.buffer, lo.tri.buffer); if (parts[0].paint) tr.push(parts[0].paint.buffer); if (disp) tr.push(disp.pos.buffer, disp.normal.buffer, disp.tri.buffer);
  postMessage({ type: 'done', parts, dowel: null, info: { pins: 0, requested: 0, notes: [], cuts: 1, ms: Math.round(performance.now() - t0) } }, [...new Set(tr)]);
}

// Text: glyph outlines as an area, aligned to the point and direction of the surface
let textFont = null;
// Text as a flat contour, capitals exactly capH high, centred on 0 (also used for the fit-test print)
function textCS(str, capH0) {
  textFont = textFont || new Font(fontData);
  let capH = 0; for (const sh of textFont.generateShapes('H', 1)) for (const v of sh.extractPoints(2).shape) capH = Math.max(capH, v.y);
  const shapes = textFont.generateShapes(str, capH0 / (capH > 0.2 ? capH : 0.7));
  const area = (P) => { let a = 0; for (let i = 0; i < P.length; i++) { const p = P[i], q = P[(i + 1) % P.length]; a += p[0] * q[1] - q[0] * p[1]; } return a / 2; };
  const polys = [];
  for (const sh of shapes) {
    const ex = sh.extractPoints(8);
    const outer = ex.shape.map((v) => [v.x, v.y]); if (area(outer) < 0) outer.reverse(); if (outer.length >= 3) polys.push(outer);
    for (const h of ex.holes) { const hh = h.map((v) => [v.x, v.y]); if (area(hh) > 0) hh.reverse(); if (hh.length >= 3) polys.push(hh); }
  }
  const cs0 = new W.CrossSection(polys, 'Positive'), bb = cs0.bounds();
  const cs = cs0.translate([-(bb.min[0] + bb.max[0]) / 2, -(bb.min[1] + bb.max[1]) / 2]); cs0.delete();
  return cs;
}
function fitTestJob(d) {
  const t0 = performance.now();
  say(tl('Baue das Passungs-Testteil …'));
  const { parts, notes } = F.buildFitTest(W, C, textCS, d.spec);
  // one part per type and side (three blocks side by side), to keep the parts list tidy
  const groups = new Map();
  for (const p of parts) { const k = p.mode + '|' + p.side; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(p.m); }
  const out = [], tr = [];
  for (const [k, list] of groups) {
    const u0 = W.Manifold.union(list); list.forEach((m) => m.delete());
    const u = u0.translate(d.at || [0, 0, 0]); u0.delete();
    const st = u.status(); const mesh = toArrays(u); u.delete();
    const disp = creasedNormals(mesh.pos, mesh.tri, 35);
    const [mode, side] = k.split('|');
    out.push({ mode, side, mesh, disp, ok: st === 'NoError' || st === 0 || st?.value === 0 });
    tr.push(mesh.pos.buffer, mesh.tri.buffer); if (disp) tr.push(disp.pos.buffer, disp.normal.buffer, disp.tri.buffer);
  }
  postMessage({ type: 'done', parts: out, notes, ms: Math.round(performance.now() - t0) }, [...new Set(tr)]);
}
function textJob(d) {
  textFont = textFont || new Font(fontData);
  const glyphs = fontData.glyphs, miss = [...new Set([...d.text].filter((ch) => ch.trim() && !glyphs[ch]))].join('');
  // Text height = cap height: choose the font size so that "H" is exactly d.size high
  let capH = 0; for (const sh of textFont.generateShapes('H', 1)) for (const v of sh.extractPoints(2).shape) capH = Math.max(capH, v.y);
  const em = d.size / (capH > 0.2 ? capH : 0.7);
  const shapes = textFont.generateShapes(d.text, em);
  const area = (P) => { let a = 0; for (let i = 0; i < P.length; i++) { const p = P[i], q = P[(i + 1) % P.length]; a += p[0] * q[1] - q[0] * p[1]; } return a / 2; };
  const polys = [];
  for (const sh of shapes) {
    const ex = sh.extractPoints(8);
    let outer = ex.shape.map((v) => [v.x, v.y]); if (area(outer) < 0) outer.reverse(); if (outer.length >= 3) polys.push(outer);
    for (const h of ex.holes) { const hh = h.map((v) => [v.x, v.y]); if (area(hh) > 0) hh.reverse(); if (hh.length >= 3) polys.push(hh); }
  }
  if (!polys.length) throw new Error(tl('Der Text enthält keine darstellbaren Zeichen.'));
  const cs0 = new W.CrossSection(polys, 'Positive');
  const bb = cs0.bounds(); const w = bb.max[0] - bb.min[0], h = bb.max[1] - bb.min[1];
  const cs = cs0.translate([-(bb.min[0] + bb.max[0]) / 2, -(bb.min[1] + bb.max[1]) / 2]); cs0.delete();
  // Range along the surface direction: engrave = from -depth to slightly above the surface, emboss = slightly
  // sunk to +height (so it also attaches on curved surfaces), separate part = 0 to +height
  const sink = Math.max(1, Math.max(w, h) * 0.08);
  const z0 = d.mode === 'engrave' ? -d.depth : d.mode === 'emboss' ? -sink : 0;
  const z1 = d.mode === 'engrave' ? sink : d.depth;
  const ex = cs.extrude(z1 - z0); cs.delete();
  const m0 = ex.translate([0, 0, z0]); ex.delete();
  // Orientation: z = surface direction, y = "up" (world Z projected into the surface, world Y on top faces),
  // rotation about z
  const n = d.at.n, P = d.at.P;
  let up = Math.abs(n[2]) > 0.9 ? [0, 1, 0] : [0, 0, 1];
  const dot = up[0] * n[0] + up[1] * n[1] + up[2] * n[2]; up = [up[0] - dot * n[0], up[1] - dot * n[1], up[2] - dot * n[2]];
  const ul = Math.hypot(...up); up = up.map((v) => v / ul);
  let x = [up[1] * n[2] - up[2] * n[1], up[2] * n[0] - up[0] * n[2], up[0] * n[1] - up[1] * n[0]];
  const a = (d.rot * Math.PI) / 180, ca = Math.cos(a), sa = Math.sin(a);
  const xr = x.map((v, k) => v * ca + up[k] * sa), yr = up.map((v, k) => v * ca - x[k] * sa);
  // Manifold expects a column-major 4x4 matrix: x, y, z axis, translation
  const m = m0.transform([xr[0], xr[1], xr[2], 0, yr[0], yr[1], yr[2], 0, n[0], n[1], n[2], 0, P[0], P[1], P[2], 1]); m0.delete();
  const mesh = toArrays(m); m.delete();
  postMessage({ type: 'done', mesh, w, h, missing: miss }, [mesh.pos.buffer, mesh.tri.buffer]);
}

// Primitives: size in mm, bottom centre at position at (half sunk in)
function primJob(d) {
  const s = d.size, seg = 64;
  let m;
  if (d.shape === 'cyl') m = W.Manifold.cylinder(s, s / 2, s / 2, seg, true);
  else if (d.shape === 'cone') m = W.Manifold.cylinder(s, s / 2, 0, seg, true);
  else if (d.shape === 'sphere') m = W.Manifold.sphere(s / 2, seg);
  else m = W.Manifold.cube([s, s, s], true);
  const moved = m.translate([d.at[0], d.at[1], d.at[2]]); m.delete();
  const mesh = toArrays(moved); moved.delete();
  const disp = creasedNormals(mesh.pos, mesh.tri, 35);
  const tr = [mesh.pos.buffer, mesh.tri.buffer]; if (disp) tr.push(disp.pos.buffer, disp.normal.buffer, disp.tri.buffer);
  postMessage({ type: 'done', mesh, disp }, [...new Set(tr)]);
}
// Union / subtract: on the original (if present) and on the working mesh
function boolJob(d) {
  const t0 = performance.now();
  say(d.op === 'union' ? tl('Vereine die Teile …') : tl('Ziehe ab …'));
  const run = (a, b) => {
    const A = fromArrays(a), B = fromArrays(b);
    const touch = (() => { const ba = A.boundingBox(), bb = B.boundingBox(); for (let k = 0; k < 3; k++) if (ba.max[k] < bb.min[k] || bb.max[k] < ba.min[k]) return false; return true; })();
    const res = d.op === 'union' ? A.add(B) : A.subtract(B);
    A.delete(); B.delete();
    if (res.isEmpty()) { res.delete(); throw new Error(d.op === 'union' ? tl('Das Vereinen ergab kein Teil.') : tl('Nach dem Abziehen bleibt nichts übrig. B ist größer als A oder umschließt es.')); }
    const out = toArrays(res); res.delete();
    return { out, touch };
  };
  const { out: hi, touch } = run(d.a, d.b);
  let lo = null;
  if (d.aLo) { say(tl('Rechne das Rechennetz nach …')); lo = run(d.aLo, d.bLo || d.b).out; }
  const paint = d.paint ? R.transferPaint(d.a.pos, d.a.tri, d.paint, hi.pos, hi.tri) : null;
  const disp = creasedNormals(hi.pos, hi.tri, d.maxTri && hi.tri.length / 3 > d.maxTri ? 45 : 35);
  const parts = [{ hi, lo, paint, disp }];
  const tr = [hi.pos.buffer, hi.tri.buffer]; if (lo) tr.push(lo.pos.buffer, lo.tri.buffer); if (paint) tr.push(paint.buffer); if (disp) tr.push(disp.pos.buffer, disp.normal.buffer, disp.tri.buffer);
  postMessage({ type: 'done', parts, info: { touch, ms: Math.round(performance.now() - t0) } }, [...new Set(tr)]);
}

// Add connectors to the original afterwards.
// Engrave a number into a cut face. P lies on the face, n points out of the part. Text is aligned like in the
// text tool (up = world Z within the face), so on the opposite side it reads mirrored.
function labelShape(str, capH, depth, P, n) {
  const cs = textCS(str, capH), ex = cs.extrude(depth + 1.5); cs.delete();
  const m0 = ex.translate([0, 0, -depth]); ex.delete();
  let up = Math.abs(n[2]) > 0.9 ? [0, 1, 0] : [0, 0, 1];
  const dt = up[0] * n[0] + up[1] * n[1] + up[2] * n[2]; up = [up[0] - dt * n[0], up[1] - dt * n[1], up[2] - dt * n[2]];
  const ul = Math.hypot(...up); up = up.map((v) => v / ul);
  const x = [up[1] * n[2] - up[2] * n[1], up[2] * n[0] - up[0] * n[2], up[0] * n[1] - up[1] * n[0]];
  const t = m0.transform([x[0], x[1], x[2], 0, up[0], up[1], up[2], 0, n[0], n[1], n[2], 0, P[0], P[1], P[2], 1]); m0.delete();
  return t;
}
function engraveLabel(M, str, capH, depth, P, n, zl) {
  const t = labelShape(str, capH, depth, P, n);
  if (zl) zl.push(t.translate([0, 0, 0]));
  const out = M.subtract(t); t.delete();
  return out;
}
function jointJobFull(d, miss, t0) {
  say(tl('Baue die Verbinder ins Original ein …'));
  const A = fromArrays(d.a), B = fromArrays(d.b);
  const r = C.applyJoint(A, B, d.pins, { ...d.conn, wantZone: true });
  const zl = [];
  if (d.label) {
    say(tl('Präge die Nummer ein …'));
    const L = d.label, nB = L.n.map((v) => -v);
    const a2 = engraveLabel(r.A, L.text, L.size, L.depth, L.p, L.n, zl); r.A.delete(); r.A = a2;
    const b2 = engraveLabel(r.B, L.text, L.size, L.depth, L.p, nB, zl); r.B.delete(); r.B = b2;
  }
  // Zone in which the parts changed, and both parts inside it as they were before: enough to take the
  // connectors out again later without keeping whole copies of the parts
  let Z = r.zone;
  if (zl.length) { const h = C.zoneHull(zl); zl.forEach((m) => m.delete()); Z = Z ? Z.add(h) : h; if (r.zone) { r.zone.delete(); h.delete(); } }
  const crop = (M) => { const c = M.intersect(Z); const out = toArrays(c); c.delete(); return out; };
  const zone = Z ? { mesh: toArrays(Z), a: { hi: crop(A) }, b: { hi: crop(B) } } : null;
  const a = toArrays(r.A), b = toArrays(r.B);
  // Sample dowel from the build (a plain cylinder would not fit the keyed holes)
  const dowel = r.dowel && d.pins.length ? toArrays(r.dowel) : null;
  A.delete(); B.delete(); r.A.delete(); r.B.delete(); if (r.dowel) r.dowel.delete();
  const pa = d.paintA ? R.transferPaint(d.a.pos, d.a.tri, d.paintA, a.pos, a.tri) : null, pb = d.paintB ? R.transferPaint(d.b.pos, d.b.tri, d.paintB, b.pos, b.tri) : null;
  // Display normals for the original here
  const dispA = creasedNormals(a.pos, a.tri, d.dispA ? 45 : 35), dispB = creasedNormals(b.pos, b.tri, d.dispB ? 45 : 35);
  // Drill the working mesh of parts with an original here as well
  let la = null, lb = null;
  if (d.la || d.lb) {
    say(tl('Baue die Verbinder ins Rechennetz ein …'));
    const LA = fromArrays(d.la || d.a), LB = fromArrays(d.lb || d.b);
    const lr = C.applyJoint(LA, LB, d.pins, { ...d.conn, skipClash: true, screwPlan: r.screws });
    if (d.la) la = toArrays(lr.A); if (d.lb) lb = toArrays(lr.B);
    if (zone && d.la) zone.a.lo = crop(LA); if (zone && d.lb) zone.b.lo = crop(LB);
    LA.delete(); LB.delete(); lr.A.delete(); lr.B.delete(); if (lr.dowel) lr.dowel.delete();
  }
  if (Z) Z.delete();
  const tr = [a.pos.buffer, a.tri.buffer, b.pos.buffer, b.tri.buffer]; if (pa) tr.push(pa.buffer); if (pb) tr.push(pb.buffer);
  for (const x of [dispA, dispB]) if (x) tr.push(x.pos.buffer, x.tri.buffer, x.normal.buffer);
  for (const x of [la, lb]) if (x) tr.push(x.pos.buffer, x.tri.buffer);
  if (dowel) tr.push(dowel.pos.buffer, dowel.tri.buffer);
  postMessage({ type: 'done', a, b, la, lb, paintA: pa, paintB: pb, clashes: r.clashes, dispA, dispB, dowel, screws: r.screws, zone, miss: miss || tl('lokal aus'), ms: t0 === undefined ? 0 : Math.round(performance.now() - t0) }, [...new Set(tr)]);
}
// Build connectors in: locally around the connectors when possible (see localjoint.js), else on the whole parts
function jointJob(d) {
  const t0 = performance.now();
  let res = null, miss = null;
  if (d.local !== false) {
    try { res = jointJobLocal(d); }
    catch (e) { miss = e instanceof LocalMiss ? e.message : String(e && e.message || e); if (!(e instanceof LocalMiss)) console.warn('Verbinder lokal fehlgeschlagen, rechne das ganze Teil', e); res = null; }
  }
  if (!res) { jointJobFull(d, miss, t0); return; }
  res.ms = Math.round(performance.now() - t0);
  const tr = [res.a.pos.buffer, res.a.tri.buffer, res.b.pos.buffer, res.b.tri.buffer]; if (res.paintA) tr.push(res.paintA.buffer); if (res.paintB) tr.push(res.paintB.buffer);
  for (const x of [res.dispA, res.dispB]) if (x) tr.push(x.pos.buffer, x.tri.buffer, x.normal.buffer);
  for (const x of [res.la, res.lb]) if (x) tr.push(x.pos.buffer, x.tri.buffer);
  if (res.dowel) tr.push(res.dowel.pos.buffer, res.dowel.tri.buffer);
  postMessage({ type: 'done', ...res }, [...new Set(tr)]);
}
function jointLabels(d) {
  if (!d.label) return null;
  const L = d.label;
  return { a: labelShape(L.text, L.size, L.depth, L.p, L.n), b: labelShape(L.text, L.size, L.depth, L.p, L.n.map((v) => -v)) };
}
function jointJobLocal(d) {
  say(tl('Baue die Verbinder ein …'));
  const r = jointLocal({ ...d.a, paint: d.paintA || null }, { ...d.b, paint: d.paintB || null }, d.pins, d.conn, jointLabels(d), true);
  let la = null, lb = null;
  if (d.la || d.lb) {
    const lr = jointLocal(d.la || d.a, d.lb || d.b, d.pins, { ...d.conn, skipClash: true, screwPlan: r.screws }, jointLabels(d), true);
    if (d.la) { la = lr.a; r.zone.a.lo = lr.zone.a.hi; }
    if (d.lb) { lb = lr.b; r.zone.b.lo = lr.zone.b.hi; }
  }
  let dowel = null;
  if (d.pins.length) { const dm = C.connectorDowel(d.pins, d.conn); if (dm) { dowel = toArrays(dm); dm.delete(); } }
  const a = r.a, b = r.b;
  // paint was carried along in the boxes (the rest keeps its colours)
  const pa = d.paintA ? a.paint : null, pb = d.paintB ? b.paint : null;
  delete a.paint; delete b.paint;
  const dispA = creasedNormals(a.pos, a.tri, d.dispA ? 45 : 35), dispB = creasedNormals(b.pos, b.tri, d.dispB ? 45 : 35);
  return { a, b, la, lb, paintA: pa, paintB: pb, clashes: r.clashes, dispA, dispB, dowel, screws: r.screws, zone: r.zone, local: true };
}
// Take built-in connectors out again: inside their zone each part gets back what it was before.
// Parts: X' = (X - Z) + X_before. For parts with an original, the working mesh is restored the same way.
function jointRemoveJob(d) {
  say(tl('Nehme die Verbinder heraus …'));
  let loc = null;
  if (d.local !== false) {
    try {
      const [a, b] = jointRemoveLocal(d.zone, [{ x: { ...d.a, paint: d.paintA || null }, before: d.beforeA.hi }, { x: { ...d.b, paint: d.paintB || null }, before: d.beforeB.hi }]);
      let la = null, lb = null;
      if (d.la || d.lb) {
        const lp = [{ x: d.la || d.a, before: d.beforeA.lo || d.beforeA.hi }, { x: d.lb || d.b, before: d.beforeB.lo || d.beforeB.hi }];
        const [xa, xb] = jointRemoveLocal(d.zone, lp);
        if (d.la) la = xa; if (d.lb) lb = xb;
      }
      loc = { a, b, la, lb };
    } catch (e) { if (!(e instanceof LocalMiss)) console.warn('Verbinder lokal herausnehmen fehlgeschlagen, rechne das ganze Teil', e); }
  }
  if (loc) {
    const { a, b, la, lb } = loc;
    const pa = d.paintA ? a.paint : null, pb = d.paintB ? b.paint : null;
    delete a.paint; delete b.paint;
    const dispA = creasedNormals(a.pos, a.tri, d.dispA ? 45 : 35), dispB = creasedNormals(b.pos, b.tri, d.dispB ? 45 : 35);
    const tr = [a.pos.buffer, a.tri.buffer, b.pos.buffer, b.tri.buffer]; if (pa) tr.push(pa.buffer); if (pb) tr.push(pb.buffer);
    for (const x of [dispA, dispB]) if (x) tr.push(x.pos.buffer, x.tri.buffer, x.normal.buffer);
    for (const x of [la, lb]) if (x) tr.push(x.pos.buffer, x.tri.buffer);
    postMessage({ type: 'done', a, b, la, lb, paintA: pa, paintB: pb, dispA, dispB, local: true }, [...new Set(tr)]);
    return;
  }
  const Z = fromArrays(d.zone);
  const restore = (x, before) => { const X = fromArrays(x), Bf = fromArrays(before); const cut = X.subtract(Z); X.delete(); const out = cut.add(Bf); cut.delete(); Bf.delete(); const arr = toArrays(out); out.delete(); return arr; };
  const a = restore(d.a, d.beforeA.hi), b = restore(d.b, d.beforeB.hi);
  let la = null, lb = null;
  if (d.la || d.lb) { say(tl('Rechne das Rechennetz nach …')); if (d.la) la = restore(d.la, d.beforeA.lo || d.beforeA.hi); if (d.lb) lb = restore(d.lb, d.beforeB.lo || d.beforeB.hi); }
  Z.delete();
  const pa = d.paintA ? R.transferPaint(d.a.pos, d.a.tri, d.paintA, a.pos, a.tri) : null, pb = d.paintB ? R.transferPaint(d.b.pos, d.b.tri, d.paintB, b.pos, b.tri) : null;
  const dispA = creasedNormals(a.pos, a.tri, d.dispA ? 45 : 35), dispB = creasedNormals(b.pos, b.tri, d.dispB ? 45 : 35);
  const tr = [a.pos.buffer, a.tri.buffer, b.pos.buffer, b.tri.buffer]; if (pa) tr.push(pa.buffer); if (pb) tr.push(pb.buffer);
  for (const x of [dispA, dispB]) if (x) tr.push(x.pos.buffer, x.tri.buffer, x.normal.buffer);
  for (const x of [la, lb]) if (x) tr.push(x.pos.buffer, x.tri.buffer);
  postMessage({ type: 'done', a, b, la, lb, paintA: pa, paintB: pb, dispA, dispB }, [...new Set(tr)]);
}

// Trim both parts to a box around the cut face (for fast, exact checks)
function cropJob(d) {
  say(tl('Bereite die Prüfung der Verbinder vor …'));
  const { min, max } = d.box;
  const size = [0, 1, 2].map((k) => max[k] - min[k]), cen = [0, 1, 2].map((k) => (max[k] + min[k]) / 2);
  const box = W.Manifold.cube(size, true).translate(cen);
  const out = {};
  for (const k of ['a', 'b']) {
    // fast path: cut the mesh with the box directly (boxclip.js), same closed result as the intersection
    try { const c = clipToBox(d[k].pos, d[k].tri, { min, max }, d[k]); out[k] = { pos: c.near.pos, tri: c.near.tri }; continue; }
    catch (e) { if (!(e instanceof LocalMiss)) console.warn('Zuschneiden per Box fehlgeschlagen', e); }
    const m = fromArrays(d[k]); const c = m.intersect(box); out[k] = toArrays(c); m.delete(); c.delete();
  }
  box.delete();
  postMessage({ type: 'done', ...out }, [out.a.pos.buffer, out.a.tri.buffer, out.b.pos.buffer, out.b.tri.buffer]);
}

// ---- Slide-in check ----
// Can the moving part (mov) be pulled straight out of the fixed one (fix), i.e. also inserted? The moving part
// is shifted step by step along the direction; if it overlaps the fixed part (intersection volume), it jams at
// that point (undercut). If straight does not work, oblique directions up to 30° are tried. Computed on the
// original, with the fixed part trimmed to the neighbourhood.
// Test helper: volume of the overlap of two parts and of its largest piece
function overlapJob(d) {
  const a = fromArrays(d.a), b = fromArrays(d.b), x = d.sub ? a.subtract(b) : a.intersect(b), v = x.volume();
  // the largest connected piece tells a real overlap from slivers along a shared cut face
  let piece = 0, box = null; for (const q of x.decompose()) { const w = q.volume(); if (w > piece) { piece = w; box = q.boundingBox(); } q.delete(); }
  a.delete(); b.delete(); x.delete();
  postMessage({ type: 'done', v, piece, box });
}
// Test helper: area of faces that have an opposite face right on top of them (paper-thin fins)
function thinJob(d) {
  const P = d.a.pos, T = d.a.tri, n = T.length / 3, c = new Float64Array(n * 3), nr = new Float64Array(n * 3), ar = new Float64Array(n), cells = new Map(), h = 0.1;
  for (let f = 0; f < n; f++) {
    const [a, b, e] = [T[3 * f], T[3 * f + 1], T[3 * f + 2]].map((v) => [P[3 * v], P[3 * v + 1], P[3 * v + 2]]);
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [e[0] - a[0], e[1] - a[1], e[2] - a[2]], x = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], l = Math.hypot(...x) || 1;
    for (let k = 0; k < 3; k++) { c[3 * f + k] = (a[k] + b[k] + e[k]) / 3; nr[3 * f + k] = x[k] / l; }
    ar[f] = l / 2;
    const key = [0, 1, 2].map((k) => Math.floor(c[3 * f + k] / h)).join();
    let s = cells.get(key); if (!s) cells.set(key, (s = [])); s.push(f);
  }
  let area = 0;
  for (let f = 0; f < n; f++) {
    const g = [0, 1, 2].map((k) => Math.floor(c[3 * f + k] / h));
    let hit = false;
    for (let dx = -1; dx <= 1 && !hit; dx++) for (let dy = -1; dy <= 1 && !hit; dy++) for (let dz = -1; dz <= 1 && !hit; dz++) {
      for (const j of cells.get([g[0] + dx, g[1] + dy, g[2] + dz].join()) || []) {
        if (j === f) continue;
        const dot = nr[3 * f] * nr[3 * j] + nr[3 * f + 1] * nr[3 * j + 1] + nr[3 * f + 2] * nr[3 * j + 2];
        if (dot > -0.95) continue;
        const dist = Math.abs((c[3 * j] - c[3 * f]) * nr[3 * f] + (c[3 * j + 1] - c[3 * f + 1]) * nr[3 * f + 1] + (c[3 * j + 2] - c[3 * f + 2]) * nr[3 * f + 2]);
        if (dist < 0.01) { hit = true; break; }
      }
    }
    if (hit) area += ar[f];
  }
  postMessage({ type: 'done', area });
}
function slideCheckJob(d) {
  say(tl('Steckprüfung: bereite die Teile vor …'));
  const mov = fromArrays(d.mov), fix = fromArrays(d.fix);
  const r = C.slideCheck(mov, fix, d.dir, { budget: d.budget || 25000, progress: say });
  mov.delete(); fix.delete();
  const hit = r.straight.hit ? toArrays(r.straight.hit) : null; if (r.straight.hit) r.straight.hit.delete();
  const tr = hit ? [hit.pos.buffer, hit.tri.buffer] : [];
  postMessage({ type: 'done', straight: { free: r.straight.free, vol: r.straight.vol, hit }, best: r.best, tried: r.tried, L: r.L, ms: r.ms }, tr);
}

// ---- Saving in the background ----
// Building and packing 3MF or writing and zipping STL files can take many seconds on large models.
function exportJob(d) {
  let data;
  // Check every part before saving (watertight, orientation, loose slivers)
  const list = d.kind === '3mf' ? d.objs : d.parts.filter((q) => q.pos);
  if (list.length) say(tl('Prüfe die Teile …'));
  const checks = list.map((q) => ({ name: q.name || q.file, ...C.meshCheck(q.pos, q.tri) }));
  if (d.kind === '3mf') { say(tl('Baue die 3MF-Datei …')); data = zipSync(C.build3MFFiles(d.objs), { level: 6 }); }
  else {
    say(tl('Schreibe die STL-Dateien …'));
    const files = d.parts.map((q) => [q.file, new Uint8Array(q.stl ? q.stl : C.toSTLArrays(q.pos, q.tri, q.name))]);
    if (files.length === 1 && !d.zip) data = files[0][1];
    else { say(tl('Packe die Dateien …')); data = zipSync(Object.fromEntries(files), { level: 6 }); }
  }
  postMessage({ type: 'done', data, checks }, [data.buffer]);
}

// ---- Exact connector checks in the background ----
// The trimmed parts stay here; the window sends only the connectors and gets the result back, so checks
// (break-out, wall thickness) do not block the UI on every input.
const jw = { key: 0, A: null, B: null, capKey: '', cap: null };
// Free the kept parts before jobs that replace parts (cut, apply connectors); the window prepares them again when needed
function jwFree() {
  if (jw.A) { jw.A.delete(); jw.B.delete(); jw.A = jw.B = null; }
  if (jw.FA) { jw.FA.delete(); jw.FB.delete(); jw.FA = jw.FB = null; }
  jw.arr = null; jw.key = 0;
}
// The whole parts as solids, built only when needed (screw head bores can reach far beyond the trimmed
// neighbourhood)
function jwFull() {
  if (!jw.FA && jw.arr) { jw.FA = fromArrays(jw.arr.a); jw.FB = fromArrays(jw.arr.b); }
  return !!jw.FA;
}
function jointPrepJob(d) {
  const { min, max, frame } = d.box;
  // positions in the frame of the cut face (rows of frame), and back
  const rot = (pos, back) => {
    const out = new Float32Array(pos.length), [u, v, w] = frame;
    for (let i = 0; i < pos.length; i += 3) {
      const x = pos[i], y = pos[i + 1], z = pos[i + 2];
      if (back) { out[i] = u[0] * x + v[0] * y + w[0] * z; out[i + 1] = u[1] * x + v[1] * y + w[1] * z; out[i + 2] = u[2] * x + v[2] * y + w[2] * z; }
      else { out[i] = u[0] * x + u[1] * y + u[2] * z; out[i + 1] = v[0] * x + v[1] * y + v[2] * z; out[i + 2] = w[0] * x + w[1] * y + w[2] * z; }
    }
    return out;
  };
  const out = {};
  for (const k of ['a', 'b']) {
    // fast path: cut the mesh with the box directly (boxclip.js) instead of building the whole solid
    try {
      const fp = frame ? { pos: rot(d[k].pos, false), tri: d[k].tri } : d[k];
      const c = clipToBox(fp.pos, fp.tri, { min, max }, fp);
      out[k] = new W.Manifold(new W.Mesh({ numProp: 3, vertProperties: frame ? rot(c.near.pos, true) : c.near.pos, triVerts: c.near.tri }));
      continue;
    } catch (e) { if (!(e instanceof LocalMiss) && !(e && e.code)) console.warn('Zuschneiden per Box fehlgeschlagen', e); }
    const size = [0, 1, 2].map((i) => max[i] - min[i]), cen = [0, 1, 2].map((i) => (max[i] + min[i]) / 2);
    let box = W.Manifold.cube(size, true).translate(cen);
    if (frame) { const [u, v, w] = frame, b2 = box.transform([u[0], u[1], u[2], 0, v[0], v[1], v[2], 0, w[0], w[1], w[2], 0, 0, 0, 0, 1]); box.delete(); box = b2; }
    const m = fromArrays(d[k]); out[k] = m.intersect(box); m.delete(); box.delete();
  }
  jwFree();
  jw.A = out.a; jw.B = out.b; jw.key = d.key;
  jw.arr = { a: d.a, b: d.b };
  postMessage({ type: 'done', key: d.key });
}
function jointExactPins(pins, co, flip) {
  let A = jw.A, B = jw.B, list = pins;
  if ((co.mode === 'peg' || co.mode === 'square' || co.mode === 'ball' || co.mode === 'swivel' || co.mode === 'screw') && flip) { [A, B] = [B, A]; list = pins.map((q) => ({ p: q.p, axis: q.axis.map((x) => -x), dir: q.dir, amin: -q.amax, amax: -q.amin })); }
  return C.jointOutside(A, B, list, co).map((r) => { const shapes = r.shapes.map((m) => { const a = toArrays(m); m.delete(); return a; }); return { out: r.out, wall: r.wall, shapes }; });
}
// Screw plan for both choices of the head side, on the whole parts (head bore depth, sideways break-out, nut
// slot), so the window can show it before applying and pick the side with the shorter bore
function screwProbeJob(d) {
  if (jw.key !== d.key || !jwFull()) { postMessage({ type: 'done', missing: true }); return; }
  const res = d.pins.map((pin) => {
    const flipPin = { p: pin.p, axis: pin.axis.map((x) => -x), amin: -pin.amax, amax: -pin.amin };
    return { a: C.screwPlan(jw.FA, jw.FB, pin, d.co), b: C.screwPlan(jw.FB, jw.FA, flipPin, d.co) };
  });
  postMessage({ type: 'done', res });
}
function jointExactJob(d) {
  if (jw.key !== d.key || !jw.A) { postMessage({ type: 'done', missing: true }); return; }
  const res = jointExactPins(d.pins, d.co, d.flip);
  const tr = []; for (const r of res) for (const a of r.shapes) tr.push(a.pos.buffer, a.tri.buffer);
  postMessage({ type: 'done', res }, tr);
}
// Pack and unpack project files
const PROJ_TYPES = { pos: Float32Array, tri: Uint32Array, farbe: Uint8Array };
function projectJob(d) {
  if (d.kind === 'save') {
    if (!d.quiet) say(tl('Packe das Projekt …'));
    const z = { 'projekt.json': new TextEncoder().encode(JSON.stringify(d.meta, null, 1)) };
    for (const [k, a] of Object.entries(d.files)) z[k] = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
    const data = zipSync(z, { level: 1 });
    postMessage({ type: 'done', data }, [data.buffer]);
    return;
  }
  say(tl('Entpacke das Projekt …'));
  let z;
  if (zipTooLarge(new Uint8Array(d.buf))) throw new Error(tl('Die Datei würde entpackt unrealistisch groß und wird nicht geöffnet (beschädigt oder manipuliert).'));
  try { z = unzipSync(new Uint8Array(d.buf)); } catch (e) { throw new Error(tl('Die Projektdatei ist beschädigt oder keine Schnittwerk-Datei.')); }
  if (!z['projekt.json']) throw new Error(tl('Das ist keine Schnittwerk-Projektdatei (projekt.json fehlt).'));
  const meta = JSON.parse(new TextDecoder().decode(z['projekt.json']));
  const files = Object.create(null), tr = [];
  for (const [k, u] of Object.entries(z)) {
    if (k === 'projekt.json' || k.length > 200) continue;
    const T = PROJ_TYPES[k.split(/[./]/).pop()]; if (!T) continue;
    const a = new T(u.slice().buffer); files[k] = a; tr.push(a.buffer);
  }
  // Display normals per part here, otherwise the window computes them on opening
  say(tl('Bereite die Ansicht vor …'));
  const disp = (meta.parts || []).map((q) => {
    const src = q.hi ? { pos: files[q.hi.pos], tri: files[q.hi.tri] } : { pos: files[q.lo.pos], tri: files[q.lo.tri] };
    if (!src.pos || !src.tri) return null;
    const r = creasedNormals(src.pos, src.tri, q.hi ? 45 : 35);
    for (const a of [r.pos, r.tri, r.normal]) if (!tr.includes(a.buffer)) tr.push(a.buffer);
    return r;
  });
  postMessage({ type: 'done', meta, files, disp }, tr);
}
// Find seam faces between parts
function seamsJob(d) {
  const out = [];
  for (const [i, j] of d.pairs) {
    const a = d.parts[i], b = d.parts[j];
    out.push({ i, j, caps: J.seamCaps(a, b) });
  }
  postMessage({ type: 'done', out });
}
function jointSuggestJob(d) {
  if (jw.key !== d.key || !jw.A) { postMessage({ type: 'done', missing: true }); return; }
  if (jw.capKey !== d.capKey) { jw.cap = d.cap; jw.capKey = d.capKey; }
  const cap = jw.cap, co = d.co, rh = (co.mode === 'square' ? Math.hypot(co.hx, co.hy) : co.radius) + co.tol, checked = [];
  const pins = J.suggestPins(cap, co, (c) => {
    if (co.mode === 'magnet' && c.flat > 0.8) return false;
    const fr = J.localFrame(cap, c.p, rh, c.normal);
    const jp = { p: c.p, axis: c.normal, amin: fr.amin, amax: fr.amax };
    if (co.mode === 'square') jp.dir = J.pinDir(cap, c.normal);
    const r = jointExactPins([jp], co, d.flip)[0];
    checked.push({ jp, ...r });
    return !r.out && !r.wall;
  });
  const tr = []; for (const r of checked) for (const a of r.shapes) tr.push(a.pos.buffer, a.tri.buffer);
  postMessage({ type: 'done', pins, checked, memo: J.getSugMemo(cap) }, tr);
}

// Multiple bodies: each becomes its own part. The triangle budget is split by size.
// tolerant: a body that cannot be repaired is reported as failed instead of stopping the whole import
function multiImport(bodies, maxTri, nTri, tolerant = false) {
  const out = [], tr = [];
  bodies.forEach((soup, i) => {
    const n = soup.length / 9;
    say(tl('Prüfe Körper {i} von {n} ({tri} Dreiecke) …', { i: i + 1, n: bodies.length, tri: tlNum(n) }));
    let m;
    if (tolerant) { try { m = C.manifoldFromTriangles(soup); } catch { out.push({ failed: true }); return; } }
    else m = C.manifoldFromTriangles(soup);
    const repair = m.repairReport || null, original = m.numTri();
    const budget = maxTri > 0 ? Math.max(30000, Math.round(maxTri * n / nTri)) : 0;
    let hi = null;
    if (budget > 0 && original > budget) {
      const a = toArrays(m);
      const s = C.simplifyToBudget(m, budget);
      if (s.changed) { hi = a; m.delete(); m = s.m; }
    }
    const lo = toArrays(m); m.delete();
    const r = { pos: lo.pos, tri: lo.tri, original, repair, hiPos: hi ? hi.pos : null, hiTri: hi ? hi.tri : null };
    tr.push(r.pos.buffer, r.tri.buffer); if (hi) tr.push(hi.pos.buffer, hi.tri.buffer);
    out.push(r);
  });
  if (tolerant && out.every((r) => r.failed)) throw new Error(tl('Kein Teil der Datei ließ sich lesen. Bitte vorher im Slicer oder in 3D Builder reparieren.'));
  postMessage({ type: 'done', bodies: out, original: nTri }, tr);
}

// Magic wand in the background: the expensive crease search per click runs here, so the window stays responsive
// on models with millions of triangles. The working mesh stays cached here while the same part is being edited.
let wandT = null, wandKey = '';
function wandJob(d) {
  if (d.lo) { wandT = R.buildTopo({ numProp: 3, vertProperties: d.lo.pos, triVerts: d.lo.tri }); wandKey = d.key; }
  if (!wandT || wandKey !== d.key) { postMessage({ type: 'done', needTopo: true }); return; }
  const items = [], tr = [];
  for (const face of d.faces) {
    R.wandSelect(wandT, face, 0.5, null, d.follow);
    const c = wandT.wandCache.get(face + ':' + d.follow);
    wandT.wandCache.delete(face + ':' + d.follow);
    if (!c) continue;
    items.push({ face, best: c.best, list: c.list.map((r) => { tr.push(r.lab.buffer); return { lab: r.lab, area: r.area, score: r.score }; }) });
  }
  postMessage({ type: 'done', items }, tr);
}

// Automatic part suggestions: computed entirely here; the window only receives the label per triangle
function autoPartsJob(d) {
  // same surface as last time -> keep topology and coarse creases (changing the detail level is fast)
  if (d.lo && (wandKey !== d.key || !wandT)) { wandT = R.buildTopo({ numProp: 3, vertProperties: d.lo.pos, triVerts: d.lo.tri }); wandKey = d.key; }
  if (!wandT || wandKey !== d.key) { postMessage({ type: 'done', needTopo: true }); return; }
  const t0 = performance.now();
  const r = R.autoParts(wandT, { tau: d.tau, progress: say });
  // build the coloured display here
  let geo = null;
  if (d.colors) {
    const T = wandT, own = r.owner, vn = R.vertexNormals(T), lift = (d.lift || 0) * (T.refLen || 0), cc = d.colors;
    let n = 0; for (let f = 0; f < T.nT; f++) if (own[f]) n++;
    const pos = new Float32Array(n * 9), col = new Float32Array(n * 9), nrm = new Float32Array(n * 9); let o = 0;
    for (let f = 0; f < T.nT; f++) {
      const id = own[f]; if (!id) continue; const c = (id - 1) % (cc.length / 3);
      for (let k = 0; k < 3; k++) { const v = T.tri[f * 3 + k]; const l = Math.hypot(vn[v * 3], vn[v * 3 + 1], vn[v * 3 + 2]) || 1; for (let j = 0; j < 3; j++) { const nj = vn[v * 3 + j] / l; pos[o + j] = T.pos[v * 3 + j] + nj * lift; nrm[o + j] = nj; } col[o] = cc[c * 3]; col[o + 1] = cc[c * 3 + 1]; col[o + 2] = cc[c * 3 + 2]; o += 3; }
    }
    geo = { pos, col, nrm };
  }
  const tr = [r.owner.buffer]; if (geo) tr.push(geo.pos.buffer, geo.col.buffer, geo.nrm.buffer);
  postMessage({ type: 'done', owner: r.owner, parts: r.parts, tried: r.tried, geo, ms: Math.round(performance.now() - t0) }, tr);
}
function regionPlanJob(d) {
  if (d.lo) { wandT = R.buildTopo({ numProp: 3, vertProperties: d.lo.pos, triVerts: d.lo.tri }); wandKey = d.key; }
  if (!wandT || wandKey !== d.key) { postMessage({ type: 'done', needTopo: true }); return; }
  const plan = R.regionPipeline(wandT, d.sel, d.sub, d.opt);
  const own = plan.T !== wandT;
  // compute the pin preview per separation line here (can be slow in the window for large cut faces)
  let previews = null;
  if (d.opt.capOpt && plan.caps.length) { try { previews = plan.caps.map((c) => R.capPreview(wandT, plan, c, d.opt.capOpt)); } catch (e) { previews = null; } }
  // kept (with its own copies of what is handed over) so that a change of the stub settings alone only works out
  // the stub again
  lastPlan = { key: d.key, T0: wandT, plan: { ...plan, T: own ? { ...plan.T, pos: plan.T.pos.slice() } : plan.T, lab: plan.lab.slice() } };
  const out = { loops: plan.loops, caps: plan.caps, extra: plan.extra, lab: plan.lab, untangled: plan.untangled, pos: own ? plan.T.pos : null, previews, wandLab: plan.wandLab || null };
  postMessage({ type: 'done', plan: out }, own ? [out.lab.buffer, out.pos.buffer] : [out.lab.buffer]);
}
// Stub settings changed: the selection and its separation lines stay, only the stub is worked out again
let lastPlan = null;
function restubJob(d) {
  if (!lastPlan || lastPlan.key !== d.key || lastPlan.T0 !== wandT || wandKey !== d.key) { postMessage({ type: 'done', caps: null }); return; }
  const plan = R.restubPlan(lastPlan.T0, lastPlan.plan, d.line);
  let previews = null;
  if (d.capOpt && plan.caps.length) { try { previews = plan.caps.map((c) => R.capPreview(lastPlan.T0, plan, c, d.capOpt)); } catch (e) { previews = null; } }
  postMessage({ type: 'done', caps: plan.caps, previews });
}

// Analyse the surface in advance: build the topology here, keep it (for magic wand clicks) and send a copy to
// the window, so the first magic wand click does not have to build it.
function topoJob(d) {
  wandT = R.buildTopo({ numProp: 3, vertProperties: d.lo.pos, triVerts: d.lo.tri }); wandKey = d.key;
  // Edges (length, bend, cost) and vertex normals as well, needed by the first click in the window
  const T = R.ensureEdges(wandT); R.vertexNormals(T);
  const out = { nT: T.nT, refLen: T.refLen, refH: T.refH }, tr = [];
  for (const k of ['pos', 'tri', 'nbr', 'cen', 'nrm', 'area', 'nbrEdge', 'edgeA', 'edgeB', 'edgeW', 'edgeBend', 'edgeCost', 'vn']) { out[k] = T[k].slice(); tr.push(out[k].buffer); }
  postMessage({ type: 'done', topo: out }, tr);
}

// Lasso: determine the area inside the closed line in the background
function lassoRegionJob(d) {
  if (d.lo) { wandT = R.buildTopo({ numProp: 3, vertProperties: d.lo.pos, triVerts: d.lo.tri }); wandKey = d.key; }
  if (!wandT || wandKey !== d.key) { postMessage({ type: 'done', needTopo: true }); return; }
  const lab = R.regionFromLoop(wandT, Array.from(d.loop));
  if (!lab) { postMessage({ type: 'done', faces: null }); return; }
  let n = 0; for (let f = 0; f < wandT.nT; f++) if (lab[f] ? !d.flip : d.flip) n++;
  const faces = new Int32Array(n); n = 0; for (let f = 0; f < wandT.nT; f++) if (lab[f] ? !d.flip : d.flip) faces[n++] = f;
  postMessage({ type: 'done', faces }, [faces.buffer]);
}

// Neck finder: cut suggestions in the background. The working mesh stays cached as a Manifold while the same
// part is being edited; only numbers and triangle lists for the preview are sent back.
let sugBody = null, sugKey = '';
const SUG_TRI = 60000;
function sugEnsure(d) {
  if (d.lo) {
    if (sugBody) sugBody.delete();
    // A coarser mesh is enough for the search: areas and directions barely change, but the search becomes many
    // times faster. The actual cut is done on the real mesh later.
    const full = fromArrays(d.lo);
    if (full.numTri() > SUG_TRI * 1.3) {
      const diag = Math.hypot(...C.bbox(full).size);
      let tol = diag * 0.0005, s = null;
      for (let i = 0; i < 10; i++) { if (s) s.delete(); s = full.simplify(tol); if (s.numTri() <= SUG_TRI) break; tol *= 1.6; }
      full.delete(); sugBody = s;
    } else sugBody = full;
    sugKey = d.key;
  }
  return sugBody && sugKey === d.key;
}
function sugPlain(k, tr) {
  const s = k.split.section;
  const out = { kind: k.kind, label: k.label, normal: k.normal, point: k.point, seed: k.seed || null, stats: k.stats, branchVol: k.branchVol, restVol: k.restVol,
    split: { local: k.split.local, branchSide: k.split.branchSide, section: { offset: s.offset, origin: s.origin, basis: s.basis, normal: s.normal, polys: s.polys, area: s.area }, branch: toArrays(k.split.branch), rest: toArrays(k.split.rest) } };
  tr.push(out.split.branch.pos.buffer, out.split.branch.tri.buffer, out.split.rest.pos.buffer, out.split.rest.tri.buffer);
  C.freeSuggestion(k);
  return out;
}
function suggestJob(d) {
  const tE = performance.now();
  const ok = sugEnsure(d); const ensureMs = Math.round(performance.now() - tE);
  if (!ok) { postMessage({ type: 'done', needBody: true }); return; }
  const tr = [];
  if (d.mode === 'one') {
    const k = C.makeCandidate(sugBody, d.c);
    postMessage({ type: 'done', cand: k ? sugPlain(k, tr) : null }, tr);
  } else if (d.mode === 'pins') {
    let pins = [];
    try { pins = C.findPlanePins(sugBody, d.normal, d.offset, d.conn, d.seed); } catch { pins = []; }
    postMessage({ type: 'done', pins: [...pins], co: pins.co || null });
  } else {
    const t0 = performance.now();
    const res = C.suggestCuts(sugBody, d.hit, d.M, d.opts || {});
    const cands = res.cands.map((k) => sugPlain(k, tr));
    postMessage({ type: 'done', cands, ms: Math.round(performance.now() - t0), ensureMs }, tr);
  }
}

// Contour tool: outline of the selected part in the drawing view and the preview of the cutting tool. The part's
// solid is kept between calls (key = part identity), so dragging points only sends the points.
let contourBody = { key: null, m: null, pos: null };
function contourViewJob(d) {
  if (d.pos) { if (contourBody.m) contourBody.m.delete(); contourBody = { key: d.key, m: fromArrays({ pos: d.pos, tri: d.tri }), pos: d.pos }; }
  if (contourBody.key !== d.key || !contourBody.m) { postMessage({ type: 'done', need: true }); return; }
  if (d.job === 'outline') { const o = C.projectOutline(contourBody.m, d.view); postMessage({ type: 'done', polys: o.polys, bb: o.bb }); return; }
  // depth-limited closed contour: the slab starts at the frontmost point of the model inside the contour
  let lim = null;
  if (d.closed && d.depth) {
    lim = C.contourSlab(C.contourFront(contourBody.pos, d.view, d.pts), d.depth.offset, d.depth.depth);
    if (!lim) { postMessage({ type: 'done', mesh: null, lim: null, empty: true }); return; }
  }
  const t = C.contourToolPreview(contourBody.m, d.view, d.pts, d.closed, lim), a = toArrays(t); t.delete();
  postMessage({ type: 'done', mesh: a, lim }, [a.pos.buffer, a.tri.buffer]);
}
// Depth range of a cut job: the front measured in the preview (so the original and the working mesh are cut in the
// same slab), or measured here if the preview did not deliver one
function contourLim(d) {
  if (!d.closed || !d.depth) return null;
  const front = d.depth.front != null ? d.depth.front : C.contourFront((d.lo || d.hi).pos, d.view, d.pts);
  const lim = C.contourSlab(front, d.depth.offset, d.depth.depth);
  if (!lim) throw new Error(tl('Innerhalb der Kontur liegt kein Material. Die Kontur muss einen Teil des Modells umschließen.'));
  return lim;
}

onmessage = async ({ data }) => {
  try {
    if (!W) { W = await Module({ wasmBinary: data.wasm }); W.setup(); C.initCore(W); R.initRegion(W); K.initChop(W); B.initBedPose(W); initLocalJoint(W); }
    if (data.job === 'wand') { wandJob(data); return; }
    if (data.job === 'regionPlan') { regionPlanJob(data); return; }
    if (data.job === 'restub') { restubJob(data); return; }
    if (data.job === 'lassoRegion') { lassoRegionJob(data); return; }
    if (data.job === 'topo') { topoJob(data); return; }
    if (data.job === 'insideGrid') { const grid = R.buildInsideGrid(data.P, data.I); postMessage({ type: 'done', grid }, [grid.start.buffer, grid.list.buffer]); return; }
    if (data.job === 'autoParts') { autoPartsJob(data); return; }
    if (data.job === 'suggest') { suggestJob(data); return; }
    if (data.job === 'paint') { paintJob(data); return; }
    if (data.job === 'hiPreview') { hiPreviewJob(data); return; }
    if (data.job === 'cut') { jwFree(); cutJob(data); return; }
    if (data.job === 'chopPlan') { chopPlanJob(data); return; }
    if (data.job === 'joint') { jwFree(); jointJob(data); return; }
    if (data.job === 'jointRemove') { jwFree(); jointRemoveJob(data); return; }
    if (data.job === 'slideCheck') { slideCheckJob(data); return; }
    if (data.job === 'overlap') { overlapJob(data); return; }
    if (data.job === 'thin') { thinJob(data); return; }
    if (data.job === 'crop') { cropJob(data); return; }
    if (data.job === 'export') { exportJob(data); return; }
    if (data.job === 'jointPrep') { jointPrepJob(data); return; }
    if (data.job === 'jointExact') { jointExactJob(data); return; }
    if (data.job === 'screwProbe') { screwProbeJob(data); return; }
    if (data.job === 'jointSuggest') { jointSuggestJob(data); return; }
    if (data.job === 'seams') { seamsJob(data); return; }
    if (data.job === 'project') { projectJob(data); return; }
    if (data.job === 'prim') { primJob(data); return; }
    if (data.job === 'text') { textJob(data); return; }
    if (data.job === 'fitTest') { fitTestJob(data); return; }
    if (data.job === 'bool') { boolJob(data); return; }
    if (data.job === 'outline' || data.job === 'contourPreview') { contourViewJob(data); return; }
    if (data.job === 'bedPoses') { const t0 = performance.now(); const r = B.bedPoses(data.pos, data.tri, { bed: data.bed, cuts: data.cuts, max: data.max || 5 }); postMessage({ type: 'done', ...r, ms: Math.round(performance.now() - t0) }); return; }
    if (data.job === 'orient') { const t0 = performance.now(); const cands = C.orientCandidates(data.pos, data.tri); postMessage({ type: 'done', cands, ms: Math.round(performance.now() - t0) }); return; }
    // 3MF in two steps so the window can ask how to open it in between: read the objects, then check/simplify them
    if (data.job === 'parse3mf') {
      say(tl('Lese {name} …', { name: data.name }));
      const r = parse3MF(data.buf);
      postMessage({ type: 'done', items: r.items, skipped: r.skipped }, r.items.map((x) => x.soup.buffer));
      return;
    }
    const { buf, ext, scale, maxTri, name } = data;
    let soup, split = data.split;
    if (data.soups) {
      // objects of a 3MF: scaled here, then one part each (keepParts) or merged into one model
      const soups = data.soups;
      if (scale !== 1) for (const a of soups) for (let i = 0; i < a.length; i++) a[i] *= scale;
      const total = soups.reduce((q, a) => q + a.length / 9, 0);
      if (data.keepParts) { multiImport(soups, maxTri, total, true); return; }
      soup = new Float32Array(soups.reduce((q, a) => q + a.length, 0)); let off = 0; for (const a of soups) { soup.set(a, off); off += a.length; }
      split = false;
    } else say(tl('Lese {name} …', { name }));
    if (data.soups) { /* ready */ }
    else if (ext === 'stl') { try { soup = new STLLoader().parse(buf).getAttribute('position').array; } catch { throw new Error(tl('Die STL-Datei ist beschädigt und lässt sich nicht lesen.')); } }
    else if (ext === 'obj') {
      const obj = new OBJLoader().parse(new TextDecoder().decode(buf));
      obj.updateMatrixWorld(true);
      const chunks = [];
      obj.traverse((o) => { if (!o.isMesh) return; let g = o.geometry.clone(); g.applyMatrix4(o.matrixWorld); if (g.index) g = g.toNonIndexed(); chunks.push(g.getAttribute('position').array); });
      const n = chunks.reduce((s, c) => s + c.length, 0);
      soup = new Float32Array(n); let off = 0; for (const c of chunks) { soup.set(c, off); off += c.length; }
    } else throw new Error(tl('Dateityp im Hintergrund nicht unterstützt'));
    if (scale !== 1 && !data.soups) for (let i = 0; i < soup.length; i++) soup[i] *= scale;
    const nTri = soup.length / 9;
    if (split !== false) {
      say(tl('Suche getrennte Körper ({n} Dreiecke) …', { n: tlNum(nTri) }));
      const sp = C.splitBodies(soup);
      if (sp.bodies.length > 1) { multiImport(sp.bodies, maxTri, nTri); return; }
    }
    say(tl('Prüfe das Netz ({n} Dreiecke, bei Millionen Dreiecken dauert das 10 bis 40 Sekunden) …', { n: tlNum(nTri) }));
    let m = C.manifoldFromTriangles(soup);
    const repair = m.repairReport || null;
    const original = m.numTri();
    let tol = 0, hiPos = null, hiTri = null;
    if (maxTri > 0 && original > maxTri) {
      // Keep the full-resolution original: for display, cutting and export
      const fm = m.getMesh();
      hiPos = new Float32Array(fm.vertProperties.length / fm.numProp * 3);
      for (let i = 0, j = 0; i < fm.vertProperties.length; i += fm.numProp, j += 3) { hiPos[j] = fm.vertProperties[i]; hiPos[j + 1] = fm.vertProperties[i + 1]; hiPos[j + 2] = fm.vertProperties[i + 2]; }
      hiTri = new Uint32Array(fm.triVerts);
      say(tl('Vereinfache {a} Dreiecke auf höchstens {b} …', { a: tlNum(original), b: tlNum(maxTri) }));
      const s = C.simplifyToBudget(m, maxTri);
      if (s.changed) { m.delete(); m = s.m; tol = s.tol; }
    }
    const mesh = m.getMesh();
    const np = mesh.numProp, vp = mesh.vertProperties;
    const pos = new Float32Array((vp.length / np) * 3);
    for (let i = 0, j = 0; i < vp.length; i += np, j += 3) { pos[j] = vp[i]; pos[j + 1] = vp[i + 1]; pos[j + 2] = vp[i + 2]; }
    const tri = new Uint32Array(mesh.triVerts);
    m.delete();
    const tr = [pos.buffer, tri.buffer]; if (hiPos) tr.push(hiPos.buffer, hiTri.buffer);
    postMessage({ type: 'done', pos, tri, original, tol, hiPos, hiTri, repair }, tr);
  } catch (e) {
    // Error in the geometry core (WebAssembly): the worker is no longer reliable and gets replaced
    const msg = e.message || String(e);
    const wasm = (typeof WebAssembly !== 'undefined' && e instanceof WebAssembly.RuntimeError) || /table index|out of bounds|unreachable|memory access|Aborted/i.test(msg);
    const memory = (typeof RangeError !== 'undefined' && e instanceof RangeError) || /memory|alloc|typed array length|Cannot read propert(y|ies) of (undefined|null)/i.test(msg);
    postMessage({ type: 'error', msg, wasm: wasm || memory, memory });
  }
};
