// Schnittwerk 3D - regression test suite
// Tests the geometry core without the UI on large test models and compares the results with the last saved
// reference.
// npm test: all models from the config file
// npm test -- --nur <name>: only models whose name contains <name>
// npm test -- --neu: save the current results as the new reference
// npm test -- --config <file>: use another config file
// Output: tests/ergebnisse/YYYY-MM-DD_HH-MM.md (table) and terminal output.
// Hard checks (FEHLER): magic wand selection survives a brush stroke, all cut parts watertight, volume preserved
// by a flat cut, fit-test print watertight and free of intersections.
// Soft checks (ABWEICHUNG): selection sizes and separation lines compared with the reference, computation time
// more than 30 % slower.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Module from 'manifold-3d';
import * as C from '../src/core.js';
import * as R from '../src/region.js';
import * as F from '../src/fittest.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const only = args.includes('--nur') ? args[args.indexOf('--nur') + 1].toLowerCase() : null;
const writeBase = args.includes('--neu');
const cfgFile = args.includes('--config') ? path.resolve(args[args.indexOf('--config') + 1]) : path.join(DIR, 'modelle.json');
const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
const basePath = path.join(DIR, 'vergleichsstand.json');
const base = fs.existsSync(basePath) ? JSON.parse(fs.readFileSync(basePath, 'utf8')) : {};
const now = {};
const rows = []; let nErr = 0, nDiff = 0;

const W = await Module(); W.setup(); C.initCore(W); R.initRegion(W);
const ms = (t) => Math.round(performance.now() - t);
function check(model, key, value, { hard = null, tolRel = 0.005, time = false } = {}) {
  const k = model + ' | ' + key; now[k] = value;
  const old = base[k];
  let res = 'ok', note = '';
  if (hard !== null && !hard) { res = 'FEHLER'; nErr++; }
  else if (old !== undefined) {
    if (time) { if (value > old * 1.3 && value - old > 200) { res = 'langsamer'; nDiff++; note = `vorher ${old} ms`; } }
    else if (typeof value === 'number' ? Math.abs(value - old) > Math.max(1e-9, Math.abs(old) * tolRel) : JSON.stringify(value) !== JSON.stringify(old)) { res = 'ABWEICHUNG'; nDiff++; note = `vorher ${JSON.stringify(old)}`; }
  }
  rows.push([model, key, typeof value === 'number' ? (time ? value + ' ms' : +value.toFixed(3)) : JSON.stringify(value), res, note]);
  const mark = res === 'ok' ? '  ' : res === 'FEHLER' ? '!!' : ' ~';
  console.log(`${mark} ${model.padEnd(12)} ${key.padEnd(44)} ${String(rows[rows.length - 1][2]).padEnd(16)} ${res} ${note}`);
}

// Read STL (binary or ASCII), triangles as Float32Array
function readSTL(file) {
  const buf = fs.readFileSync(file);
  const n = buf.readUInt32LE(80);
  if (84 + n * 50 === buf.length) {
    const out = new Float32Array(n * 9);
    for (let t = 0; t < n; t++) { const o = 84 + t * 50 + 12; for (let k = 0; k < 9; k++) out[t * 9 + k] = buf.readFloatLE(o + k * 4); }
    return out;
  }
  const v = [...buf.toString('utf8').matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)].flatMap((m) => [+m[1], +m[2], +m[3]]);
  return Float32Array.from(v);
}
const comps = (T, lab) => { const seen = new Uint8Array(T.nT); let n = 0; for (let f = 0; f < T.nT; f++) { if (!lab[f] || seen[f]) continue; n++; const q = [f]; seen[f] = 1; for (let i = 0; i < q.length; i++) { const x = q[i]; for (let k = 0; k < 3; k++) { const g = T.nbr[x * 3 + k]; if (g >= 0 && lab[g] && !seen[g]) { seen[g] = 1; q.push(g); } } } } return n; };
const closed = (m) => { if (!m || m.isEmpty()) return false; const s = m.status(); return s === 0 || s === 'NoError' || s?.value === 0 || String(s?.constructor?.name || '').includes('NoError'); };
const count = (lab) => { let n = 0; for (let i = 0; i < lab.length; i++) n += lab[i]; return n; };
const OPT = (T, extra) => Object.assign({ snap: true, follow: 0.6, openR: T.refLen * 1.5, line: { smoothLine: 14, maxMove: 1.0, flush: true } }, extra);

for (const mod of cfg.modelle) {
  if (only && !mod.name.toLowerCase().includes(only)) continue;
  const file = path.isAbsolute(mod.datei) ? mod.datei : path.join(cfg.ordner, mod.datei);
  if (!fs.existsSync(file)) { console.log(`-- ${mod.name}: Datei fehlt (${file}), übersprungen`); continue; }
  const M = mod.name;
  console.log(`\n== ${M} (${path.basename(file)})`);
  // Load like the app: weld, place on the ground, working mesh with at most 400 000 triangles
  let t = performance.now();
  let hi = C.manifoldFromTriangles(readSTL(file));
  const b = C.bbox(hi); const hi2 = hi.translate([-(b.min[0] + b.max[0]) / 2, -(b.min[1] + b.max[1]) / 2, -b.min[2]]); hi.delete(); hi = hi2;
  check(M, 'Laden: Original geschlossen', closed(hi), { hard: closed(hi) });
  check(M, 'Laden: Dreiecke Original', hi.numTri(), { tolRel: 0 });
  const lo = C.simplifyToBudget(hi, 400000).m;
  check(M, 'Laden: Zeit (Verschweißen + Rechennetz)', ms(t), { time: true });
  t = performance.now(); const T = R.buildTopo(lo); check(M, 'Oberfläche analysieren: Zeit', ms(t), { time: true });

  // 1) Magic wand at fixed spots, three tolerances
  const faces = []; for (let i = 0; i < 8; i++) faces.push(Math.floor(((i * 7919 + 13) % 1000) / 1000 * T.nT));
  t = performance.now();
  const sizes = [];
  for (const f of faces) for (const tol of [-1, 0, 1]) sizes.push(count(R.wandSelect(T, f, 0.5 + tol / 6, null, 0.6)));
  check(M, 'Zauberstab: Zeit für 24 Klicks', ms(t), { time: true });
  check(M, 'Zauberstab: Auswahlgrößen (24 Klicks)', sizes);

  // 2) Magic wand, then a brush stroke along the contour: the selection must stay complete
  let kept = 0, keptOf = 0, pieces = [];
  t = performance.now();
  for (const f of faces.slice(0, 4)) {
    const sel = R.wandSelect(T, f, 0.5, null, 0.6); const n = count(sel);
    if (n < 100 || n > T.nT * 0.3) continue;
    const lab0 = R.regionPipeline(T, sel, null, OPT(T, {})).lab;
    const border = []; for (let g = 0; g < T.nT; g++) if (lab0[g]) for (let k = 0; k < 3; k++) { const h = T.nbr[g * 3 + k]; if (h >= 0 && !lab0[h]) { border.push(g); break; } }
    const band = new Set(); border.forEach((g, i) => { if (i % 4) return; const gd = R.brushGeodesic(T, g, [T.cen[g * 3], T.cen[g * 3 + 1], T.cen[g * 3 + 2]], T.refLen * 3); for (let k = 0; k < gd.length; k += 2) band.add(gd[k]); });
    const bf = Int32Array.from(band), all = Uint8Array.from(sel); for (const g of bf) all[g] = 1;
    const lab = R.regionPipeline(T, all, null, OPT(T, { snapSel: sel, overrides: [{ faces: bf, op: 'add' }] })).lab;
    for (let g = 0; g < T.nT; g++) if (lab0[g]) { keptOf++; if (lab[g]) kept++; }
    pieces.push(comps(T, lab));
  }
  check(M, 'Zauberstab+Pinsel: Markierung erhalten (%)', keptOf ? +(100 * kept / keptOf).toFixed(2) : 100, { hard: kept === keptOf });
  check(M, 'Zauberstab+Pinsel: Stücke je Auswahl', pieces);
  check(M, 'Zauberstab+Pinsel: Zeit', ms(t), { time: true });

  // 3) Plane: flat cut (volume preserved) and every connector type on the working mesh
  const bb = C.bbox(lo), zc = bb.min[2] + bb.size[2] * (mod.schnitthoehe ?? 0.5);
  const v0 = lo.volume();
  for (const mode of ['none', 'dowel', 'peg', 'magnet', 'ball', 'swivel']) {
    const P = { dowel: [2.5, 12, 0.15], peg: [3, 12, 0.2], magnet: [3, 3, 0.1], ball: [5, 8, 0.25], swivel: [3, 10, 0.2] }[mode];
    const conn = mode === 'none' ? null : { mode, count: 2, radius: P[0], length: P[1], tol: P[2], wall: 1.2, depthExtra: 0.5, minSpacing: P[0] * 4, key: mode === 'peg' || mode === 'dowel' };
    t = performance.now();
    let r = null, err = null; try { r = C.cutPlane(lo, [0, 0, 1], zc, conn); } catch (e) { err = e.message; }
    const tt = ms(t);
    if (!r) { check(M, `Ebene ${mode}: Schnitt`, err, { hard: false }); continue; }
    const ok = r.parts.every(closed);
    check(M, `Ebene ${mode}: Teile geschlossen`, ok, { hard: ok });
    if (mode === 'none') { const vs = r.parts.reduce((a, p) => a + p.volume(), 0); const d = Math.abs(vs - v0) / v0 * 100; check(M, 'Ebene none: Volumenfehler (%)', +d.toFixed(4), { hard: d < 0.05 }); }
    else check(M, `Ebene ${mode}: Verbinder gesetzt / Kollision`, [r.pins.length, !!r.clash]);
    check(M, `Ebene ${mode}: Zeit`, tt, { time: true });
    r.parts.forEach((p) => p.delete()); if (r.dowel) r.dowel.delete();
  }

  // 4) Magic wand cut with tapered pin on the working mesh
  {
    let f = faces.find((g) => { const n = count(R.wandSelect(T, g, 0.5, null, 0.6)); return n > 2000 && n < T.nT * 0.3; });
    if (f !== undefined) {
      t = performance.now();
      const sel = R.wandSelect(T, f, 0.5, null, 0.6);
      const plan = R.regionPipeline(T, sel, null, OPT(T, {}));
      let r = null, err = null;
      try { r = R.executeRegionCut(lo, T, plan, plan.caps.map(() => ({ type: 'plug', height: 8, taper: 8, size: 0.55, tol: 0.2, wall: 1.2, key: true })), null); } catch (e) { err = e.message; }
      if (!r) check(M, 'Zauberstab-Schnitt: ausgeführt', err, { hard: false });
      else {
        const ok = r.parts.every(closed);
        check(M, 'Zauberstab-Schnitt: Teile geschlossen', ok, { hard: ok });
        check(M, 'Zauberstab-Schnitt: Trennlinien / Teile', [plan.caps.length, r.parts.length]);
        r.parts.forEach((p) => p.delete());
      }
      check(M, 'Zauberstab-Schnitt: Zeit', ms(t), { time: true });
    }
  }

  // 5) Lasso: ring around the model at half height, area inside the line
  {
    const P = T.pos, cx = 0, cy = 0, z = bb.min[2] + bb.size[2] * 0.55, pts = [];
    for (let k = 0; k < 8; k++) { const a = k / 8 * 2 * Math.PI; let best = -1, bd = -1;
      for (let i = 0; i < P.length / 3; i++) { if (Math.abs(P[i * 3 + 2] - z) > bb.size[2] * 0.01) continue; const dx = P[i * 3] - cx, dy = P[i * 3 + 1] - cy, r = Math.hypot(dx, dy); if (r < 1e-6 || (dx * Math.cos(a) + dy * Math.sin(a)) / r < 0.98) continue; if (r > bd) { bd = r; best = i; } }
      if (best >= 0) pts.push(best); }
    t = performance.now();
    const loop = []; for (let i = 0; i < pts.length; i++) { const s = R.lassoPath(T, [pts[i], pts[(i + 1) % pts.length]], false, null, false)[0]; for (let k = 0; k < s.length - 1; k++) loop.push(s[k]); }
    const lab = pts.length >= 3 ? R.regionFromLoop(T, loop) : null;
    check(M, 'Lasso: Fläche gefunden', !!lab, { hard: !!lab });
    if (lab) check(M, 'Lasso: Anteil innen (%)', +(100 * count(lab) / T.nT).toFixed(2), { tolRel: 0.02 });
    check(M, 'Lasso: Zeit', ms(t), { time: true });
  }
  // 6) Part suggestions: count and time; with a reference segmentation ("segmentierung") also the hit rate
  {
    t = performance.now(); const ap = R.autoParts(T, { tau: 1.3 }); const tap = ms(t);
    check(M, 'Teile-Vorschläge: Anzahl', ap.parts.length, { tolRel: 0.15 });
    check(M, 'Teile-Vorschläge: Zeit', tap, { time: true });
    if (mod.segmentierung) {
      const sf = path.isAbsolute(mod.segmentierung) ? mod.segmentierung : path.join(cfg.ordner, mod.segmentierung);
      if (fs.existsSync(sf)) {
        const gt = segReference(T, readSTL(sf)), r = segScore(T, gt.lab, gt.n, ap.owner, ap.parts.length);
        check(M, 'Teile-Vorschläge: Referenzteile gefunden', r.found, { tolRel: 0 });
        check(M, 'Teile-Vorschläge: mittlere Überdeckung (%)', r.iou, { tolRel: 0.05 });
      }
    }
  }
  lo.delete(); hi.delete();
}

// 6) Fit-test print (independent of the model)
{
  const textCS = (str, h) => { const polys = []; [...str].forEach((ch, i) => { if (ch.trim()) { const x = i * h * 0.7; polys.push([[x, 0], [x + h * 0.5, 0], [x + h * 0.5, h], [x, h]]); } }); const cs = new W.CrossSection(polys, 'Positive'); const b = cs.bounds(); const r = cs.translate([-(b.min[0] + b.max[0]) / 2, -(b.min[1] + b.max[1]) / 2]); cs.delete(); return r; };
  const t = performance.now();
  const { parts } = F.buildFitTest(W, C, textCS, { wall: 1.2, plugR: 5, types: [{ mode: 'plug', tol: 0.2, height: 8, taper: 8, key: true }, { mode: 'peg', radius: 3, length: 12, tol: 0.2, key: true }, { mode: 'dowel', radius: 2.5, length: 12, tol: 0.15, key: true }, { mode: 'ball', radius: 5, length: 8, tol: 0.25 }, { mode: 'swivel', radius: 3, length: 10, tol: 0.2 }] });
  const ok = parts.every((p) => closed(p.m));
  let ov = 0; for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) { const I = parts[i].m.intersect(parts[j].m); if (I.volume() > 0.01) ov++; I.delete(); }
  check('Passungstest', 'alle Teile geschlossen', ok, { hard: ok });
  check('Passungstest', 'Überschneidungen', ov, { hard: ov === 0 });
  check('Passungstest', 'Teile', parts.length, { tolRel: 0 });
  check('Passungstest', 'Zeit', ms(t), { time: true });
}

// 7) Slide-in check: straight pocket fits, mushroom (undercut) jams, oblique pocket only works at an angle
{
  const Mf = W.Manifold, block = Mf.cube([40, 40, 20], true).translate([0, 0, 10]);
  const cyl = Mf.cylinder(10, 5, 5, 48, false).translate([0, 0, 10]);
  const pilz = (() => { const d = Mf.cylinder(3, 8, 8, 48, false).translate([0, 0, 11]); const r = cyl.add(d); d.delete(); return r; })();
  const schr = (() => { const c = Mf.cylinder(30, 5, 5, 48, true).rotate([20, 0, 0]).translate([0, 0, 20]); const r = c.intersect(block); c.delete(); return r; })();
  const t = performance.now();
  for (const [name, mov, frei, best] of [['gerade', cyl, true, 0], ['Pilz', pilz, false, -1], ['schräg 20°', schr, false, 20]]) {
    const fix = block.subtract(mov); const r = C.slideCheck(mov, fix, [0, 0, 1], { budget: 20000 }); fix.delete(); if (r.straight.hit) r.straight.hit.delete();
    const okS = (r.straight.free === Infinity) === frei;
    check('Steckprüfung', name + ': gerade frei', okS, { hard: okS });
    const okB = best < 0 ? r.best.free !== Infinity : r.best.free === Infinity && r.best.tilt === best;
    check('Steckprüfung', name + ': beste Richtung', okB, { hard: okB });
  }
  check('Steckprüfung', 'Zeit', ms(t), { time: true });
  [block, cyl, pilz, schr].forEach((m) => m.delete());
}

const stamp = new Date().toISOString().slice(0, 16).replace('T', '_').replace(':', '-');
fs.mkdirSync(path.join(DIR, 'ergebnisse'), { recursive: true });
const md = [`# Testreihe ${stamp}`, '', `Fehler: ${nErr} · Abweichungen/langsamer: ${nDiff} · Vergleichsstand: ${Object.keys(base).length ? 'vorhanden' : 'keiner (erster Lauf)'}`, '',
  '| Modell | Prüfung | Wert | Ergebnis | Hinweis |', '|---|---|---|---|---|', ...rows.map((r) => '| ' + r.map((c) => String(c).replace(/\|/g, '/')).join(' | ') + ' |')].join('\n');
fs.writeFileSync(path.join(DIR, 'ergebnisse', stamp + '.md'), md);
// New checks (or timings on a new computer) are silently added to the reference the first time
const added = Object.keys(now).filter((k) => !(k in base));
if (writeBase) { fs.writeFileSync(basePath, JSON.stringify({ ...base, ...now }, null, 1)); console.log('\nVergleichsstand neu gespeichert.'); }
else if (added.length) { const nb = { ...base }; for (const k of added) nb[k] = now[k]; fs.writeFileSync(basePath, JSON.stringify(nb, null, 1)); console.log(`\n${added.length} neue Werte in den Vergleichsstand übernommen.`); }
console.log(`\nFertig: ${nErr} Fehler, ${nDiff} Abweichungen. Bericht: tests/ergebnisse/${stamp}.md`);
process.exit(nErr ? 1 : 0);

// Reference segmentation: separate the bodies (connect only via edges with exactly 2 triangles), scale them to
// the model's dimensions, and give each triangle of the working mesh the body of the nearest reference triangle.
function segReference(T, S) {
  const nS = S.length / 9, vmap = new Map(), vid = new Int32Array(nS * 3); let nv = 0;
  for (let i = 0; i < nS * 3; i++) { const k = S[i * 3].toFixed(4) + ',' + S[i * 3 + 1].toFixed(4) + ',' + S[i * 3 + 2].toFixed(4); let v = vmap.get(k); if (v === undefined) { v = nv++; vmap.set(k, v); } vid[i] = v; }
  vmap.clear();
  const par = new Int32Array(nS).map((_, i) => i), find = (x) => { while (par[x] !== x) { par[x] = par[par[x]]; x = par[x]; } return x; };
  // Separate bodies: connect only via edges with exactly 2 triangles (4 meet at an edge on shared faces)
  const cnt = new Map(); for (let t = 0; t < nS; t++) for (let k = 0; k < 3; k++) { const a = vid[t * 3 + k], b = vid[t * 3 + (k + 1) % 3]; const key = a < b ? a * 4294967296 + b : b * 4294967296 + a; cnt.set(key, (cnt.get(key) || 0) + 1); }
  const first = new Map();
  for (let t = 0; t < nS; t++) for (let k = 0; k < 3; k++) { const a = vid[t * 3 + k], b = vid[t * 3 + (k + 1) % 3]; const key = a < b ? a * 4294967296 + b : b * 4294967296 + a; if (cnt.get(key) !== 2) continue; const f = first.get(key); if (f === undefined) first.set(key, t); else { const p = find(f), q = find(t); if (p !== q) par[q] = p; } }
  cnt.clear(); first.clear();
  const csz = new Map(); for (let t = 0; t < nS; t++) { const r = find(t); csz.set(r, (csz.get(r) || 0) + 1); }
  const minT = Math.max(500, nS * 0.001), comp = new Map(), sl = new Int32Array(nS).fill(-1);
  for (let t = 0; t < nS; t++) { const r = find(t); if (csz.get(r) < minT) continue; let c = comp.get(r); if (c === undefined) { c = comp.size; comp.set(r, c); } sl[t] = c; }
  const box = (P) => { const mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9]; for (let i = 0; i < P.length; i += 3) for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], P[i + k]); mx[k] = Math.max(mx[k], P[i + k]); } return { mn, mx }; };
  const A = box(T.pos), B = box(S), k = (A.mx[2] - A.mn[2]) / (B.mx[2] - B.mn[2]);
  const sc = new Float32Array(nS * 3), cs = (A.mx[0] - A.mn[0]) / 150, cells = new Map(), key = (x, y, z) => x + ',' + y + ',' + z;
  for (let t = 0; t < nS; t++) { if (sl[t] < 0) continue; for (let j = 0; j < 3; j++) { let v = (S[t * 9 + j] + S[t * 9 + 3 + j] + S[t * 9 + 6 + j]) / 3; v = j < 2 ? (v - (B.mn[j] + B.mx[j]) / 2) * k + (A.mn[j] + A.mx[j]) / 2 : (v - B.mn[2]) * k + A.mn[2]; sc[t * 3 + j] = v; } const kk = key(Math.floor(sc[t * 3] / cs), Math.floor(sc[t * 3 + 1] / cs), Math.floor(sc[t * 3 + 2] / cs)); let a = cells.get(kk); if (!a) cells.set(kk, (a = [])); a.push(t); }
  const lab = new Int32Array(T.nT).fill(-1);
  for (let f = 0; f < T.nT; f++) { const c = [T.cen[f * 3], T.cen[f * 3 + 1], T.cen[f * 3 + 2]], ix = Math.floor(c[0] / cs), iy = Math.floor(c[1] / cs), iz = Math.floor(c[2] / cs); let best = -1, bd = Infinity;
    for (let r = 1; r <= 4 && best < 0; r++) for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) for (let dz = -r; dz <= r; dz++) { const a = cells.get(key(ix + dx, iy + dy, iz + dz)); if (!a) continue; for (const s of a) { const d = (sc[s * 3] - c[0]) ** 2 + (sc[s * 3 + 1] - c[1]) ** 2 + (sc[s * 3 + 2] - c[2]) ** 2; if (d < bd) { bd = d; best = s; } } }
    if (best >= 0) lab[f] = sl[best]; }
  return { lab, n: comp.size };
}
// Hit: a reference part (>= 0.3 % of the surface) counts as found if a suggestion covers at least 50 % of it
// (IoU)
function segScore(T, gt, nG, owner, nP) {
  let tot = 0; for (let f = 0; f < T.nT; f++) tot += T.area[f];
  const gA = new Float64Array(nG), pA = new Float64Array(nP + 1), I = new Map();
  for (let f = 0; f < T.nT; f++) { const g = gt[f], p = owner[f], a = T.area[f]; if (g >= 0) gA[g] += a; pA[p] += a; if (g >= 0) { const k = g * 65536 + p; I.set(k, (I.get(k) || 0) + a); } }
  let found = 0, sum = 0, n = 0;
  for (let g = 0; g < nG; g++) { if (gA[g] < 0.003 * tot) continue; n++; let best = 0; for (let p = 0; p <= nP; p++) { const i = I.get(g * 65536 + p) || 0; if (!i) continue; const u = i / (gA[g] + pA[p] - i); if (u > best) best = u; } sum += best; if (best >= 0.5) found++; }
  return { found, iou: Math.round((100 * sum) / Math.max(1, n)) };
}
