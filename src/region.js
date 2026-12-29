// ===== Select a region on the surface and cut along its separation line =====
import { initCoreRef, fullyInsideExt, applyConnectorsExt, pickSpreadExt, bbox, dropSlivers } from './core.js';
import { earClip, isSimple } from './poly2d.js';
import { clipToBox, stitch, LocalMiss, MeshArrays, meshVolume, pieces as meshPieces, initBoxClip } from './boxclip.js';
import { pointTri2 } from './joints.js';
import { tl, locale } from './i18n.js';

let W = null;
export function initRegion(wasm) { W = wasm; initCoreRef(wasm); initBoxClip(wasm); }

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const norm = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

// ---------- Topology ----------
// From a Manifold (or {vertProperties, triVerts, numProp}): positions, triangles, neighbours per triangle,
// normals, centroids. Designed for meshes with several million triangles (typed arrays only).
export function buildTopo(m) {
  const mesh = m.getMesh ? m.getMesh() : m;
  const np = mesh.numProp || 3, vp = mesh.vertProperties;
  const nV = vp.length / np;
  const pos = new Float64Array(nV * 3);
  for (let i = 0; i < nV; i++) { pos[i * 3] = vp[i * np]; pos[i * 3 + 1] = vp[i * np + 1]; pos[i * 3 + 2] = vp[i * np + 2]; }
  const tri = new Uint32Array(mesh.triVerts);
  const nT = tri.length / 3;
  if (np !== 3) {
    // With extra properties vertices are duplicated: weld them by position
    const remap = new Uint32Array(nV); const key = new Map();
    for (let i = 0; i < nV; i++) {
      const k = pos[i * 3].toFixed(5) + ',' + pos[i * 3 + 1].toFixed(5) + ',' + pos[i * 3 + 2].toFixed(5);
      let r = key.get(k); if (r === undefined) { r = i; key.set(k, i); } remap[i] = r;
    }
    for (let i = 0; i < tri.length; i++) tri[i] = remap[tri[i]];
  }
  // Half-edges per start vertex (CSR); find the twin edge via the list of the target vertex
  const cnt = new Uint32Array(nV + 1);
  for (let i = 0; i < tri.length; i++) cnt[tri[i] + 1]++;
  for (let v = 0; v < nV; v++) cnt[v + 1] += cnt[v];
  const fill = cnt.slice(0, nV); const he = new Uint32Array(tri.length);
  for (let i = 0; i < tri.length; i++) he[fill[tri[i]]++] = i; // half-edge i = (tri[i] -> tri[next])
  const nbr = new Int32Array(nT * 3).fill(-1);
  for (let t = 0; t < nT; t++) for (let k = 0; k < 3; k++) {
    const a = tri[t * 3 + k], b = tri[t * 3 + (k + 1) % 3];
    for (let j = cnt[b]; j < cnt[b + 1]; j++) {
      const h = he[j]; const f = (h / 3) | 0, kk = h - f * 3;
      if (tri[f * 3 + (kk + 1) % 3] === a) { nbr[t * 3 + k] = f; break; }
    }
  }
  const cen = new Float64Array(nT * 3), nrm = new Float64Array(nT * 3), area = new Float64Array(nT);
  let sumL = 0;
  for (let t = 0; t < nT; t++) {
    const a = tri[t * 3] * 3, b = tri[t * 3 + 1] * 3, c = tri[t * 3 + 2] * 3;
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1e-12;
    area[t] = l / 2;
    nrm[t * 3] = nx / l; nrm[t * 3 + 1] = ny / l; nrm[t * 3 + 2] = nz / l;
    cen[t * 3] = (pos[a] + pos[b] + pos[c]) / 3; cen[t * 3 + 1] = (pos[a + 1] + pos[b + 1] + pos[c + 1]) / 3; cen[t * 3 + 2] = (pos[a + 2] + pos[b + 2] + pos[c + 2]) / 3;
    sumL += Math.hypot(ux, uy, uz);
  }
  return { pos, tri, nT, nbr, cen, nrm, area, refLen: sumL / Math.max(1, nT) };
}

// Transfer a selection from one (simplified) mesh to another (e.g. the original): each triangle gets the label
// of the nearest triangle in the source mesh.
export function transferLabels(Ts, labS, Tt) {
  const cs = Math.max(Ts.refLen || 1, 1e-6) * 2;
  let mn = [Infinity, Infinity, Infinity];
  for (let f = 0; f < Ts.nT; f++) for (let c = 0; c < 3; c++) mn[c] = Math.min(mn[c], Ts.cen[f * 3 + c]);
  const key = (x, y, z) => (((Math.floor((x - mn[0]) / cs) * 73856093) ^ (Math.floor((y - mn[1]) / cs) * 19349663) ^ (Math.floor((z - mn[2]) / cs) * 83492791)) >>> 0);
  // Grid: cell -> list of source triangles, plus a label summary per cell (1 = all off, 2 = all on, 3 = mixed)
  const cells = new Map();
  for (let f = 0; f < Ts.nT; f++) {
    const k = key(Ts.cen[f * 3], Ts.cen[f * 3 + 1], Ts.cen[f * 3 + 2]);
    let c = cells.get(k); if (!c) { c = { f: [], s: 0 }; cells.set(k, c); }
    c.f.push(f); c.s |= labS[f] ? 2 : 1;
  }
  const out = new Uint8Array(Tt.nT);
  const blockCache = new Map();
  for (let t = 0; t < Tt.nT; t++) {
    const x = Tt.cen[t * 3], y = Tt.cen[t * 3 + 1], z = Tt.cen[t * 3 + 2];
    const ix = Math.floor((x - mn[0]) / cs), iy = Math.floor((y - mn[1]) / cs), iz = Math.floor((z - mn[2]) / cs);
    const bk = ((ix * 73856093) ^ (iy * 19349663) ^ (iz * 83492791)) >>> 0;
    let st = blockCache.get(bk);
    if (st === undefined) {
      st = 0;
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
        const c = cells.get((((ix + dx) * 73856093) ^ ((iy + dy) * 19349663) ^ ((iz + dz) * 83492791)) >>> 0); if (c) st |= c.s;
      }
      blockCache.set(bk, st);
    }
    if (st === 1) { out[t] = 0; continue; }
    if (st === 2) { out[t] = 1; continue; }
    // mixed or empty: search for the nearest source triangle (further out if needed)
    let best = -1, bd = Infinity;
    for (let r = 1; r <= 4 && best < 0; r++) {
      for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) for (let dz = -r; dz <= r; dz++) {
        if (Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) < r - (r === 1 ? 1 : 0)) continue;
        const c = cells.get((((ix + dx) * 73856093) ^ ((iy + dy) * 19349663) ^ ((iz + dz) * 83492791)) >>> 0); if (!c) continue;
        for (const f of c.f) { const d = (Ts.cen[f * 3] - x) ** 2 + (Ts.cen[f * 3 + 1] - y) ** 2 + (Ts.cen[f * 3 + 2] - z) ** 2; if (d < bd) { bd = d; best = f; } }
      }
    }
    out[t] = best >= 0 ? labS[best] : 0;
  }
  return out;
}

// ---------- Edge weights: valleys (concave edges) are cheap to cut through ----------
function edgeCost(T, i, j, alpha) {
  const ci = [T.cen[i * 3], T.cen[i * 3 + 1], T.cen[i * 3 + 2]], cj = [T.cen[j * 3], T.cen[j * 3 + 1], T.cen[j * 3 + 2]];
  const ni = [T.nrm[i * 3], T.nrm[i * 3 + 1], T.nrm[i * 3 + 2]], nj = [T.nrm[j * 3], T.nrm[j * 3 + 1], T.nrm[j * 3 + 2]];
  const d = sub(cj, ci);
  const dist = len(d);
  const bend = Math.max(0, 1 - dot(ni, nj));
  const concave = dot(ni, d) > 1e-9 * dist || dot(nj, mul(d, -1)) > 1e-9 * dist;
  return dist * (1 + (concave ? alpha : alpha * 0.08) * bend);
}

// Binary heap
class Heap {
  constructor() { this.k = []; this.v = []; }
  push(key, val) { const k = this.k, v = this.v; let i = k.length; k.push(key); v.push(val); while (i > 0) { const p = (i - 1) >> 1; if (k[p] <= k[i]) break; [k[p], k[i]] = [k[i], k[p]]; [v[p], v[i]] = [v[i], v[p]]; i = p; } }
  pop() {
    const k = this.k, v = this.v; const rk = k[0], rv = v[0]; const lk = k.pop(), lv = v.pop();
    if (k.length) { k[0] = lk; v[0] = lv; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < k.length && k[l] < k[m]) m = l; if (r < k.length && k[r] < k[m]) m = r; if (m === i) break; [k[m], k[i]] = [k[i], k[m]]; [v[m], v[i]] = [v[i], v[m]]; i = m; } }
    return [rk, rv];
  }
  get size() { return this.k.length; }
}

// ---------- Segmentation ----------
// Two stages: (1) weighted distances to the include and exclude points as a prior, (2) minimum cut (max flow)
// with edge costs that are cheap along valleys. The separation line thus follows the creases and edges of the
// model and still stays short.
// seeds: [{face, label: 1 (include) | 0 (exclude)}], opts.follow (0..1): how strongly valleys are preferred
export function segment(T, seeds, opts = {}) {
  const nT = T.nT;
  const lab = new Uint8Array(nT);
  const sel = seeds.filter((s) => s.label === 1);
  if (!sel.length) return lab;
  let exc = seeds.filter((s) => s.label === 0);
  const follow = opts.follow ?? 0.6;
  if (!T.edgeW) prepareEdges(T);
  if (!exc.length) return segmentAuto(T, sel, follow, opts);
  const d1 = dijkstra(T, sel.map((s) => s.face)), d0 = dijkstra(T, exc.map((s) => s.face));
  // Max-flow graph
  const lam = 0.6 * (1 - follow) + 0.05;
  const g = new FlowGraph(nT + 2, nT * 2 + T.edgeA.length * 2);
  const S = nT, Tt = nT + 1;
  const fixed = new Int8Array(nT).fill(-1);
  for (const s of sel) fixed[s.face] = 1;
  for (const s of exc) fixed[s.face] = 0;
  const INF = 1e18;
  for (let f = 0; f < nT; f++) {
    const sz = Math.sqrt(T.area[f]) * 1.5;
    let c1, c0; // cost if f gets label 1 or 0
    if (fixed[f] === 1) { c1 = 0; c0 = INF; }
    else if (fixed[f] === 0) { c1 = INF; c0 = 0; }
    else {
      const a = d1[f], b = d0[f];
      const r = !isFinite(a) ? 1 : !isFinite(b) ? 0 : a / (a + b + 1e-12); // 0 = close to the selection
      c1 = lam * sz * r; c0 = lam * sz * (1 - r);
    }
    const m = Math.min(c1, c0);
    if (c0 - m > 0) g.addEdge(S, f, c0 - m, 0); // cut -> f on the sink side -> label 0 costs c0
    if (c1 - m > 0) g.addEdge(f, Tt, c1 - m, 0);
  }
  for (let e = 0; e < T.edgeA.length; e++) {
    const w = T.edgeW[e] * edgeFactor(T.edgeBend[e], follow);
    g.addEdge(T.edgeA[e], T.edgeB[e], w, w);
  }
  g.maxflow(S, Tt);
  const side = g.sourceSide(S);
  for (let f = 0; f < nT; f++) lab[f] = side[f] ? 1 : 0;
  smoothLabels(T, lab, seeds, opts.smooth ?? 2);
  return lab;
}

// Edge factor: a concave bend (valley) makes cutting cheap
// Mean edge length (refLen) and reference height (refH) exactly as prepareEdges computes them, without building
// the edge arrays (expensive on meshes with millions of triangles)
function refStats(T) {
  let nE = 0, sumL = 0;
  for (let f = 0; f < T.nT; f++) for (let k = 0; k < 3; k++) { const g = T.nbr[f * 3 + k]; if (g < 0 || g < f) continue; sumL += edgeLen(T, f, k); nE++; }
  T.refLen = sumL / Math.max(1, nE);
  const bb = [Infinity, -Infinity, Infinity, -Infinity, Infinity, -Infinity];
  for (let i = 0; i < T.pos.length; i += 3) { bb[0] = Math.min(bb[0], T.pos[i]); bb[1] = Math.max(bb[1], T.pos[i]); bb[2] = Math.min(bb[2], T.pos[i + 1]); bb[3] = Math.max(bb[3], T.pos[i + 1]); bb[4] = Math.min(bb[4], T.pos[i + 2]); bb[5] = Math.max(bb[5], T.pos[i + 2]); }
  T.refH = T.refHOverride || 0.012 * Math.hypot(bb[1] - bb[0], bb[3] - bb[2], bb[5] - bb[4]);
}
function edgeLen(T, f, k) {
  const a = T.tri[f * 3 + k] * 3, b = T.tri[f * 3 + (k + 1) % 3] * 3;
  return Math.hypot(T.pos[a] - T.pos[b], T.pos[a + 1] - T.pos[b + 1], T.pos[a + 2] - T.pos[b + 2]);
}
// Bend of the edge between faces f and g (as in prepareEdges)
function edgeBendOf(T, f, g) {
  const cen = T.cen, nrm = T.nrm, i = f * 3, j = g * 3, H = T.refH;
  const dx = cen[j] - cen[i], dy = cen[j + 1] - cen[i + 1], dz = cen[j + 2] - cen[i + 2];
  const dist = Math.hypot(dx, dy, dz) || 1e-9;
  const c = nrm[i] * nrm[j] + nrm[i + 1] * nrm[j + 1] + nrm[i + 2] * nrm[j + 2];
  const theta = Math.acos(Math.max(-1, Math.min(1, c)));
  const concave = (nrm[i] - nrm[j]) * dx + (nrm[i + 1] - nrm[j + 1]) * dy + (nrm[i + 2] - nrm[j + 2]) * dz >= 0;
  const curv = Math.min(3, (theta / dist) * H);
  return concave ? curv : -curv;
}
function edgeFactor(bend, follow) {
  if (bend <= 0) return 1 + Math.min(2, -bend) * 0.5; // convex edge: slightly more expensive
  const k = 2 + 10 * follow;
  return Math.max(1e-6, Math.exp(-k * bend)); // lower bound: otherwise capacities become numerically zero
}

// Exported so the worker can precompute the edges
export function ensureEdges(T) { if (!T.edgeW) prepareEdges(T); return T; }
function prepareEdges(T) {
  let nE = 0;
  for (let f = 0; f < T.nT; f++) for (let k = 0; k < 3; k++) { const g = T.nbr[f * 3 + k]; if (g >= 0 && g > f) nE++; }
  const A = new Int32Array(nE), B = new Int32Array(nE), Wt = new Float64Array(nE), Bend = new Float64Array(nE);
  T.nbrEdge = new Int32Array(T.nT * 3).fill(-1);
  let e = 0, sumL = 0;
  for (let f = 0; f < T.nT; f++) for (let k = 0; k < 3; k++) {
    const g = T.nbr[f * 3 + k]; if (g < 0 || g < f) continue;
    const a = T.tri[f * 3 + k] * 3, b = T.tri[f * 3 + (k + 1) % 3] * 3;
    const L = Math.hypot(T.pos[a] - T.pos[b], T.pos[a + 1] - T.pos[b + 1], T.pos[a + 2] - T.pos[b + 2]);
    sumL += L; A[e] = f; B[e] = g; Wt[e] = L;
    T.nbrEdge[f * 3 + k] = e;
    for (let kk = 0; kk < 3; kk++) if (T.nbr[g * 3 + kk] === f) T.nbrEdge[g * 3 + kk] = e;
    e++;
  }
  T.refLen = sumL / Math.max(1, nE);
  // Bend per length, normalised to a fixed length (independent of mesh resolution)
  const bb = [Infinity, -Infinity, Infinity, -Infinity, Infinity, -Infinity];
  for (let i = 0; i < T.pos.length; i += 3) { bb[0] = Math.min(bb[0], T.pos[i]); bb[1] = Math.max(bb[1], T.pos[i]); bb[2] = Math.min(bb[2], T.pos[i + 1]); bb[3] = Math.max(bb[3], T.pos[i + 1]); bb[4] = Math.min(bb[4], T.pos[i + 2]); bb[5] = Math.max(bb[5], T.pos[i + 2]); }
  const H = T.refHOverride || 0.012 * Math.hypot(bb[1] - bb[0], bb[3] - bb[2], bb[5] - bb[4]);
  T.refH = H;
  const cen = T.cen, nrm = T.nrm;
  T.edgeCost = new Float64Array(nE);
  for (let e2 = 0; e2 < nE; e2++) {
    const i = A[e2] * 3, j = B[e2] * 3;
    const dx = cen[j] - cen[i], dy = cen[j + 1] - cen[i + 1], dz = cen[j + 2] - cen[i + 2];
    const dist = Math.hypot(dx, dy, dz) || 1e-9;
    const c = nrm[i] * nrm[j] + nrm[i + 1] * nrm[j + 1] + nrm[i + 2] * nrm[j + 2];
    const theta = Math.acos(Math.max(-1, Math.min(1, c)));
    const concave = (nrm[i] - nrm[j]) * dx + (nrm[i + 1] - nrm[j + 1]) * dy + (nrm[i + 2] - nrm[j + 2]) * dz >= 0; // normals converge = valley
    const curv = Math.min(3, (theta / dist) * H);
    Bend[e2] = concave ? curv : -curv;
    T.edgeCost[e2] = dist * (1 + 4 * Math.max(0, Bend[e2]));
  }
  T.edgeA = A; T.edgeB = B; T.edgeW = Wt; T.edgeBend = Bend;
}

function dijkstra(T, sources) {
  const dist = new Float64Array(T.nT).fill(Infinity);
  const heap = new Heap();
  for (const s of sources) { dist[s] = 0; heap.push(0, s); }
  while (heap.size) {
    const [d, f] = heap.pop();
    if (d > dist[f]) continue;
    for (let k = 0; k < 3; k++) {
      const g = T.nbr[f * 3 + k]; if (g < 0) continue;
      const e = T.nbrEdge[f * 3 + k];
      const nd = d + (e >= 0 ? T.edgeCost[e] : 1);
      if (nd < dist[g]) { dist[g] = nd; heap.push(nd, g); }
    }
  }
  return dist;
}

// Include points only: try several ranges and take the boundary that lies best in valleys (a natural part such
// as a sword, head or arm)
function segmentAuto(T, sel, follow, opts) {
  const cands = autoCandidates(T, sel, follow, [0.1, 0.17, 0.26, 0.38, 0.52]);
  let best = null;
  for (const c of cands) if (!best || c.score < best.score * 0.92) best = c;
  const lab = best ? best.lab : new Uint8Array(T.nT);
  smoothLabels(T, lab, sel, opts.smooth ?? 2);
  return lab;
}

// Candidates for different ranges: the cheapest closed cut around the selection each
function autoCandidates(T, sel, follow, fracs) {
  const d1 = dijkstra(T, sel.map((s) => s.face));
  let maxD = 0; for (let f = 0; f < T.nT; f++) if (isFinite(d1[f]) && d1[f] > maxD) maxD = d1[f];
  const out = [];
  for (const frac of fracs) {
    const R = maxD * frac;
    const ids = []; const map = new Int32Array(T.nT).fill(-1);
    for (let f = 0; f < T.nT; f++) if (d1[f] < R * 1.25) { map[f] = ids.length; ids.push(f); }
    const n = ids.length;
    const g = new FlowGraph(n + 2, n * 2 + n * 2);
    const S = n, Tt = n + 1;
    for (const s of sel) if (map[s.face] >= 0) g.addEdge(S, map[s.face], 1e18, 0);
    let ring = 0;
    for (let i = 0; i < n; i++) if (d1[ids[i]] >= R) { g.addEdge(i, Tt, 1e18, 0); ring++; }
    if (!ring) continue;
    let geomLen = 0;
    for (let e = 0; e < T.edgeA.length; e++) {
      const a = map[T.edgeA[e]], b = map[T.edgeB[e]];
      if (a < 0 || b < 0) continue;
      const w = T.edgeW[e] * edgeFactor(T.edgeBend[e], follow);
      g.addEdge(a, b, w, w);
    }
    const flow = g.maxflow(S, Tt);
    const side = g.sourceSide(S);
    const lab = new Uint8Array(T.nT);
    let area = 0;
    for (let i = 0; i < n; i++) if (side[i]) { lab[ids[i]] = 1; area += T.area[ids[i]]; }
    for (let e = 0; e < T.edgeA.length; e++) if (lab[T.edgeA[e]] !== lab[T.edgeB[e]]) geomLen += T.edgeW[e];
    out.push({ lab, area, frac, score: flow / Math.max(geomLen, 1e-9) }); // mean edge factor along the boundary: small = follows valleys
  }
  return out;
}

function farthestFace(T, sel) {
  const d0 = new Float64Array(T.nT).fill(Infinity); const h = new Heap();
  for (const s of sel) { d0[s.face] = 0; h.push(0, s.face); }
  let far = sel[0].face;
  while (h.size) {
    const [d, f] = h.pop(); if (d > d0[f]) continue; far = f;
    for (let k = 0; k < 3; k++) { const g = T.nbr[f * 3 + k]; if (g < 0) continue; const nd = d + Math.hypot(T.cen[g * 3] - T.cen[f * 3], T.cen[g * 3 + 1] - T.cen[f * 3 + 1], T.cen[g * 3 + 2] - T.cen[f * 3 + 2]); if (nd < d0[g]) { d0[g] = nd; h.push(nd, g); } }
  }
  return far;
}

// Max flow (Dinic) with typed arrays
class FlowGraph {
  constructor(n, mEst) {
    this.n = n; this.head = new Int32Array(n).fill(-1);
    this.to = new Int32Array(mEst * 2 + 16); this.nxt = new Int32Array(mEst * 2 + 16); this.cap = new Float64Array(mEst * 2 + 16); this.m = 0;
  }
  grow() {
    const L = this.to.length * 2;
    const g = (A, C) => { const b = new C(L); b.set(A); return b; };
    this.to = g(this.to, Int32Array); this.nxt = g(this.nxt, Int32Array); this.cap = g(this.cap, Float64Array);
  }
  addEdge(u, v, c, rc) {
    if (this.m + 2 > this.to.length) this.grow();
    let e = this.m++; this.to[e] = v; this.cap[e] = c; this.nxt[e] = this.head[u]; this.head[u] = e;
    e = this.m++; this.to[e] = u; this.cap[e] = rc; this.nxt[e] = this.head[v]; this.head[v] = e;
  }
  // Boykov-Kolmogorov max flow: much faster than Dinic on surface meshes because the search trees are reused
  // after each augmentation.
  maxflow(s, t) {
    const n = this.n, EPS = 1e-12;
    const to = this.to, nxt = this.nxt, cap = this.cap, head = this.head;
    const tree = new Uint8Array(n), pe = new Int32Array(n).fill(-1), ts = new Int32Array(n), dist = new Int32Array(n);
    const TERM = -2, FREE = -1;
    const aq = new Int32Array(n + 1), inQ = new Uint8Array(n); let ah = 0, at = 0, alen = 0;
    const push = (v) => { if (inQ[v]) return; inQ[v] = 1; aq[at] = v; at = at === n ? 0 : at + 1; alen++; };
    const pop = () => { const v = aq[ah]; ah = ah === n ? 0 : ah + 1; alen--; inQ[v] = 0; return v; };
    const par = (v) => (tree[v] === 1 ? to[pe[v] ^ 1] : to[pe[v]]);
    tree[s] = 1; pe[s] = TERM; tree[t] = 2; pe[t] = TERM; ts[s] = ts[t] = 1; dist[s] = dist[t] = 1;
    push(s); push(t);
    let time = 1, flow = 0;
    const orphans = []; 
    while (alen) {
      const p = pop();
      if (!tree[p]) continue;
      let mid = -1, a = -1, b = -1;
      for (let e = head[p]; e >= 0; e = nxt[e]) {
        const q = to[e];
        if (tree[p] === 1) {
          if (cap[e] <= EPS) continue;
          if (!tree[q]) { tree[q] = 1; pe[q] = e; ts[q] = ts[p]; dist[q] = dist[p] + 1; push(q); }
          else if (tree[q] === 2) { mid = e; a = p; b = q; break; }
        } else {
          if (cap[e ^ 1] <= EPS) continue;
          if (!tree[q]) { tree[q] = 2; pe[q] = e ^ 1; ts[q] = ts[p]; dist[q] = dist[p] + 1; push(q); }
          else if (tree[q] === 1) { mid = e ^ 1; a = q; b = p; break; }
        }
      }
      if (mid < 0) continue;
      push(p); // revisit p later
      time++;
      // Bottleneck
      let f = cap[mid];
      for (let v = a; pe[v] !== TERM; v = to[pe[v] ^ 1]) f = Math.min(f, cap[pe[v]]);
      for (let v = b; pe[v] !== TERM; v = to[pe[v]]) f = Math.min(f, cap[pe[v]]);
      cap[mid] -= f; cap[mid ^ 1] += f; flow += f;
      for (let v = a; pe[v] !== TERM;) { const e = pe[v], u = to[e ^ 1]; cap[e] -= f; cap[e ^ 1] += f; if (cap[e] <= EPS) { pe[v] = FREE; orphans.push(v); } v = u; }
      for (let v = b; pe[v] !== TERM;) { const e = pe[v], u = to[e]; cap[e] -= f; cap[e ^ 1] += f; if (cap[e] <= EPS) { pe[v] = FREE; orphans.push(v); } v = u; }
      // Adoption
      while (orphans.length) {
        const v = orphans.pop(), tv = tree[v];
        let best = -1, dmin = 1e9;
        for (let e = head[v]; e >= 0; e = nxt[e]) {
          const u = to[e];
          if (tree[u] !== tv) continue;
          const ok = tv === 1 ? cap[e ^ 1] > EPS : cap[e] > EPS;
          if (!ok || pe[u] === FREE) continue;
          // Root reachable?
          let d = 0, j = u, good = false;
          for (;;) {
            if (ts[j] === time) { d += dist[j]; good = true; break; }
            if (pe[j] === TERM) { ts[j] = time; dist[j] = 1; d += 1; good = true; break; }
            if (pe[j] === FREE) break;
            d++; j = par(j);
          }
          if (!good) continue;
          if (d < dmin) { dmin = d; best = e; }
          // Remember distances along the path
          for (let k = u, dd = d; ts[k] !== time; k = par(k)) { ts[k] = time; dist[k] = dd; dd--; }
        }
        if (best >= 0) { pe[v] = tv === 1 ? best ^ 1 : best; ts[v] = time; dist[v] = dmin + 1; continue; }
        for (let e = head[v]; e >= 0; e = nxt[e]) {
          const u = to[e];
          if (tree[u] !== tv) continue;
          if (tv === 1 ? cap[e ^ 1] > EPS : cap[e] > EPS) push(u);
          if (pe[u] >= 0 && par(u) === v) { pe[u] = FREE; orphans.push(u); }
        }
        tree[v] = 0;
      }
    }
    this.flow = flow;
    return flow;
  }
  maxflowDinic(s, t) {
    const n = this.n, level = new Int32Array(n), it = new Int32Array(n), q = new Int32Array(n);
    const stackV = new Int32Array(n), stackE = new Int32Array(n);
    let flow = 0;
    for (let round = 0; round < 10000; round++) {
      level.fill(-1); level[s] = 0; let qh = 0, qt = 0; q[qt++] = s;
      while (qh < qt) { const u = q[qh++]; for (let e = this.head[u]; e >= 0; e = this.nxt[e]) { if (this.cap[e] > 1e-12 && level[this.to[e]] < 0) { level[this.to[e]] = level[u] + 1; q[qt++] = this.to[e]; } } }
      if (level[t] < 0) break;
      for (let i = 0; i < n; i++) it[i] = this.head[i];
      // Iterative DFS: find and saturate paths
      for (;;) {
        let sp = 0; let u = s; let found = false;
        while (true) {
          if (u === t) { found = true; break; }
          let e = it[u];
          while (e >= 0 && !(this.cap[e] > 1e-12 && level[this.to[e]] === level[u] + 1)) e = this.nxt[e];
          it[u] = e;
          if (e < 0) { // dead end
            level[u] = -1;
            if (sp === 0) break;
            sp--; u = stackV[sp]; it[u] = this.nxt[it[u]];
            continue;
          }
          stackV[sp] = u; stackE[sp] = e; sp++; u = this.to[e];
        }
        if (!found) break;
        let f = Infinity; for (let i = 0; i < sp; i++) f = Math.min(f, this.cap[stackE[i]]);
        for (let i = 0; i < sp; i++) { const e = stackE[i]; this.cap[e] -= f; this.cap[e ^ 1] += f; }
        flow += f;
      }
    }
    this.flow = flow;
    return flow;
  }
  sourceSide(s) {
    const vis = new Uint8Array(this.n); const st = [s]; vis[s] = 1;
    while (st.length) { const u = st.pop(); for (let e = this.head[u]; e >= 0; e = this.nxt[e]) if (this.cap[e] > 1e-12 && !vis[this.to[e]]) { vis[this.to[e]] = 1; st.push(this.to[e]); } }
    return vis;
  }
}

// Smooth jagged edges and remove small islands
function smoothLabels(T, lab, seeds, iters) {
  const fixed = new Set(seeds.map((s) => s.face));
  for (let it = 0; it < iters; it++) {
    const flip = [];
    for (let f = 0; f < T.nT; f++) {
      if (fixed.has(f)) continue;
      let same = 0;
      for (let k = 0; k < 3; k++) { const g = T.nbr[f * 3 + k]; if (g >= 0 && lab[g] === lab[f]) same++; }
      if (same <= 1) flip.push(f);
    }
    if (!flip.length) break;
    for (const f of flip) lab[f] = 1 - lab[f];
  }
  // Islands: assign connected regions without a seed to their neighbour
  const comp = new Int32Array(T.nT).fill(-1);
  const members = new Int32Array(T.nT); // members of the current region; also used as the stack
  let c = 0;
  for (let f = 0; f < T.nT; f++) {
    if (comp[f] >= 0) continue;
    let nm = 1, top = 0; members[0] = f; comp[f] = c;
    while (top < nm) { const x = members[top++]; for (let k = 0; k < 3; k++) { const g = T.nbr[x * 3 + k]; if (g >= 0 && comp[g] < 0 && lab[g] === lab[f]) { comp[g] = c; members[nm++] = g; } } }
    let seeded = false;
    if (fixed.size) for (let i = 0; i < nm; i++) if (fixed.has(members[i])) { seeded = true; break; }
    if (!seeded && (nm < 0.002 * T.nT || nm < 30)) for (let i = 0; i < nm; i++) lab[members[i]] = 1 - lab[members[i]];
    c++;
  }
}

// ---------- Separation lines (closed loops) ----------
// Directed edges a->b of selected triangles whose neighbour is not selected
export function boundaryLoops(T, lab) {
  const next = new Map();
  for (let f = 0; f < T.nT; f++) {
    if (!lab[f]) continue;
    for (let k = 0; k < 3; k++) {
      const g = T.nbr[f * 3 + k];
      if (g >= 0 && lab[g]) continue;
      const a = T.tri[f * 3 + k], b = T.tri[f * 3 + (k + 1) % 3];
      if (!next.has(a)) next.set(a, []);
      next.get(a).push(b);
    }
  }
  const loops = [];
  while (next.size) {
    const start = next.keys().next().value;
    const loop = [start];
    let cur = start;
    for (let guard = 0; guard < 1e7; guard++) {
      const outs = next.get(cur);
      const nb = outs.pop();
      if (!outs.length) next.delete(cur);
      if (nb === start) break;
      if (!next.has(nb)) { break; }
      loop.push(nb); cur = nb;
    }
    if (loop.length >= 3) loops.push(loop);
  }
  return loops;
}

export function loopPoints(T, loop) { return loop.map((v) => [T.pos[v * 3], T.pos[v * 3 + 1], T.pos[v * 3 + 2]]); }

// ---------- Cap for a loop ----------
// Returns triangles (vertex indices, plus a new centre if needed) oriented for part A (selected)
// Largest distance of a line point from its mean plane up to which the cap is a flat ear-clipped polygon (mm)
const PLANAR_TOL = 0.02;
function capLoop(T, loop, extraVerts, collar = 0) {
  const P = loopPoints(T, loop);
  const n = P.length;
  // Newell normal
  let N = [0, 0, 0];
  for (let i = 0; i < n; i++) { const a = P[i], b = P[(i + 1) % n]; N[0] += (a[1] - b[1]) * (a[2] + b[2]); N[1] += (a[2] - b[2]) * (a[0] + b[0]); N[2] += (a[0] - b[0]) * (a[1] + b[1]); }
  N = norm(N);
  const N0 = N;
  const c = mul(P.reduce((s, p) => add(s, p), [0, 0, 0]), 1 / n);
  const proj = (N) => {
    const ref = Math.abs(N[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const u = norm(cross(ref, N)), v = cross(N, u);
    return { u, v, P2: P.map((p) => { const d = sub(p, c); return [dot(d, u), dot(d, v)]; }) };
  };
  let pr = proj(N);
  const pr0 = pr;
  // Strongly wavy line: its projection onto the mean plane self-intersects. Then look for another view direction
  // in which the line does not cross itself (as close to the mean one as possible).
  if (!isSimple(pr.P2)) {
    const K = 4000; let best = null, bestD = -2;
    for (let k = 0; k < K; k++) {
      const z = 1 - (k + 0.5) / K, r = Math.sqrt(1 - z * z), ph = k * 2.399963;
      const ref = Math.abs(N[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
      const a = norm(cross(ref, N)), b = cross(N, a);
      const dir = norm(add(add(mul(a, r * Math.cos(ph)), mul(b, r * Math.sin(ph))), mul(N, z)));
      if (z < 0.96) break; // tilted more than 16°: prefer the soap film, it follows the line more naturally
      const q = proj(dir);
      if (isSimple(q.P2)) { best = { dir, q }; bestD = z; break; }
    }
    if (best) { N = best.dir; pr = best.q; }
  }
  const { u, v, P2 } = pr;
  // Loop a->b belongs to A; A's cap needs b->a, i.e. reversed order
  const R = [...loop].reverse(), R2 = [...P2].reverse();
  let sA = 0; for (let i = 0; i < n; i++) { const a = R2[i], b = R2[(i + 1) % n]; sA += a[0] * b[1] - b[0] * a[1]; }
  let tris = [], filmTris = null;
  // A cap built only from the line points (ear clipping) is a fan of long thin triangles. Unless the line is
  // exactly planar, they lie at slightly different angles and show as streaks and facets on the printed face.
  // Every line that leaves its mean plane gets the smooth soap film instead. "wavy" (clearly curved) is only
  // reported to the user.
  let dev = 0, D = 0;
  for (let i = 0; i < n; i++) { dev = Math.max(dev, Math.abs(dot(sub(P[i], c), N0))); D = Math.max(D, Math.hypot(pr0.P2[i][0], pr0.P2[i][1])); }
  const wavy = dev > Math.max(0.3, 0.06 * D);
  const curved = dev > PLANAR_TOL;
  const projSimple = isSimple(R2);
  let simple = !curved && projSimple;
  if (simple) {
    const faces = earClip(R2);
    if (faces) for (const [i, j, k] of faces) tris.push([R[i], R[j], R[k]]);
    else simple = false;
  }
  let film = false;
  if (!simple) {
    // No view direction without self-intersection: span a soap-film surface (harmonic disc). It attaches only to
    // the 3D line, which never intersects itself, and therefore stays clean.
    const Q = R.map((vtx, i) => P[n - 1 - i]);
    if (collar) { const w = collarWall(T, R, Q, N0, collar, extraVerts); tris = w.tris; filmTris = w.film; }
    else tris = soapFilm(Q, R, extraVerts);
    // "film" means the line crosses itself in every view (then the selection gets untangled). For a line that is
    // merely wavy but clean, the soap film is intended and the selection stays as it is.
    film = !projSimple;
  }
  return { tris, filmTris, normal: N, newell: N0, center: c, basis: { u, v, w: N }, poly2: P2, simple: simple || film || curved, film, dome: wavy,
    // Frame for pins and connectors: always the mean plane of the line
    pf: { center: c, basis: { u: pr0.u, v: pr0.v, w: N0 }, normal: N0, poly2: pr0.P2 } };
}

// Disc made of rings: outer ring = line (vertices R with positions Q), fewer points towards the inside, rings
// zipped together; inner points are smoothed (discrete harmonic).
function soapFilm(Q, R, extraVerts) {
  const n = Q.length;
  // angle by arc length
  const ang = new Float64Array(n); let L = 0;
  for (let i = 0; i < n; i++) { ang[i] = L; L += len(sub(Q[(i + 1) % n], Q[i])); }
  for (let i = 0; i < n; i++) ang[i] = (ang[i] / L) * Math.PI * 2;
  const c = mul(Q.reduce((s, p) => add(s, p), [0, 0, 0]), 1 / n);
  const pts = [], ids = []; // inner points: position, index
  const at = (phi) => { // point on the line at angle phi (linear)
    let lo = 0, hi = n; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (ang[m] <= phi) lo = m; else hi = m; }
    const a0 = ang[lo], a1 = lo + 1 < n ? ang[lo + 1] : Math.PI * 2, t = a1 > a0 ? (phi - a0) / (a1 - a0) : 0;
    return add(mul(Q[lo], 1 - t), mul(Q[(lo + 1) % n], t));
  };
  const rings = [{ ids: R.slice(), ang: Array.from(ang) }];
  let m = n, r = 1;
  while (m > 6) {
    const m2 = Math.max(6, Math.floor(m * 0.72));
    r *= m2 / m; m = m2;
    const ringIds = [], ringAng = [];
    for (let k = 0; k < m; k++) {
      const phi = ((k + 0.5 * (rings.length % 2)) / m) * Math.PI * 2;
      const p = add(c, mul(sub(at(phi), c), r));
      const id = extraVerts.base + extraVerts.list.length; extraVerts.list.push(p);
      pts.push(p); ids.push(id); ringIds.push(id); ringAng.push(phi);
    }
    rings.push({ ids: ringIds, ang: ringAng });
  }
  const cid = extraVerts.base + extraVerts.list.length; extraVerts.list.push(c.slice()); pts.push(extraVerts.list[extraVerts.list.length - 1]); ids.push(cid);
  const tris = [];
  // Zip two rings together (same winding as line R)
  for (let k = 0; k + 1 < rings.length; k++) {
    const A = rings[k], B = rings[k + 1];
    let i = 0, j = 0; const na = A.ids.length, nb = B.ids.length;
    // Start point of B: closest angle to A[0]
    let j0 = 0, bd = Infinity; for (let t = 0; t < nb; t++) { const d = Math.abs(((B.ang[t] - A.ang[0] + 3 * Math.PI) % (2 * Math.PI)) - Math.PI); if (d < bd) { bd = d; j0 = t; } }
    const angA = (t) => A.ang[t % na] + (t >= na ? 2 * Math.PI : 0);
    const angB = (t) => { const idx = (j0 + t) % nb; let a = B.ang[idx]; const base = B.ang[j0]; while (a < base) a += 2 * Math.PI; if (t >= nb) a += 2 * Math.PI; return a - base + A.ang[0]; };
    while (i < na || j < nb) {
      const ai = A.ids[i % na], ai1 = A.ids[(i + 1) % na], bj = B.ids[(j0 + j) % nb], bj1 = B.ids[(j0 + j + 1) % nb];
      const advA = j >= nb || (i < na && angA(i + 1) <= angB(j + 1));
      if (advA) { tris.push([ai, ai1, bj]); i++; } else { tris.push([ai, bj1, bj]); j++; }
    }
  }
  const last = rings[rings.length - 1].ids;
  for (let t = 0; t < last.length; t++) tris.push([last[t], last[(t + 1) % last.length], cid]);
  // Smoothing: move each inner vertex to the mean of its neighbours
  const nb = new Map(); const addN = (a, b) => { let s = nb.get(a); if (!s) nb.set(a, (s = new Set())); s.add(b); };
  for (const [a, b, d] of tris) { addN(a, b); addN(b, a); addN(b, d); addN(d, b); addN(a, d); addN(d, a); }
  const posOf = (id) => id >= extraVerts.base ? extraVerts.list[id - extraVerts.base] : null;
  const boundary = new Map(R.map((id, i) => [id, Q[i]]));
  const P = (id) => boundary.get(id) || posOf(id);
  const inner = ids.map((id) => ({ id, nbs: [...nb.get(id)] }));
  for (let it = 0; it < 150; it++) for (const v of inner) {
    let x = 0, y = 0, z = 0; for (const w of v.nbs) { const q = P(w); x += q[0]; y += q[1]; z += q[2]; }
    const k = v.nbs.length, p = posOf(v.id); p[0] = x / k; p[1] = y / k; p[2] = z / k;
  }
  return tris;
}

// Ear clipping that keeps all vertices (including collinear ones) and prefers well-shaped ears. Returns
// triangles as indices, oriented like the polygon
// ---------- Build parts from a selection ----------
function manifoldFrom(T, faceList, capTris, extra) { return manifoldFromMesh(faceArrays(T, faceList, capTris, extra)); }
// Vertex and triangle arrays of the faces plus cap triangles (shared vertices, no merging needed)
function faceArrays(T, faceList, capTris, extra) {
  // Mapping via a typed array instead of a Map, with preallocated arrays
  const nV0 = T.pos.length / 3, nX = extra && extra.list ? extra.list.length : 0;
  const map = new Int32Array(nV0 + nX + 1).fill(-1);
  const nTri = faceList.length + capTris.length;
  const verts = new Float32Array(Math.min(nV0 + nX, nTri * 3) * 3 + 3);
  const out = new Uint32Array(nTri * 3);
  let nv = 0, o = 0;
  const vid = (v) => {
    let i = map[v];
    if (i < 0) {
      i = map[v] = nv++;
      if (v < nV0) { verts[i * 3] = T.pos[v * 3]; verts[i * 3 + 1] = T.pos[v * 3 + 1]; verts[i * 3 + 2] = T.pos[v * 3 + 2]; }
      else { const p = extra.list[v - extra.base]; verts[i * 3] = p[0]; verts[i * 3 + 1] = p[1]; verts[i * 3 + 2] = p[2]; }
    }
    return i;
  };
  for (const f of faceList) { out[o++] = vid(T.tri[f * 3]); out[o++] = vid(T.tri[f * 3 + 1]); out[o++] = vid(T.tri[f * 3 + 2]); }
  for (const t of capTris) { out[o++] = vid(t[0]); out[o++] = vid(t[1]); out[o++] = vid(t[2]); }
  return { pos: verts.slice(0, nv * 3), tri: out };
}
export function manifoldFromMesh({ pos, tri }) {
  const mesh = new W.Mesh({ numProp: 3, vertProperties: pos, triVerts: tri });
  // The vertices are already unique (shared indices) and merging is expensive on large meshes. Retry with
  // merging only if the build fails without it.
  try { const m = new W.Manifold(mesh); if (m.status && m.status() !== 'NoError' && m.status() !== 0) { m.delete(); throw new Error('status'); } return m; }
  catch (e) { mesh.merge(); return new W.Manifold(mesh); }
}

// Create the plan: loops + caps (for the preview), no boolean operations yet
export function planRegionCut(T0, lab, opts = {}) {
  if (opts.paths && opts.paths.length) lab = trimPathEars(T0, lab, opts.paths);
  const loops = boundaryLoops(T0, lab);
  // Smooth the separation line: pull the line vertices towards the mean of their neighbours within the tangent
  // plane. smoothLine = passes, maxMove = maximum shift in edge lengths (smooth: 14 / 1.0; precise: 2 / 0.45).
  // Both parts use the same shifted vertices, so they still fit together exactly.
  const T = Object.assign({}, T0, { pos: Float64Array.from(T0.pos) });
  const vn = vertexNormals(T0);
  const maxMove = (T0.refLen || 1) * (opts.maxMove ?? 0.45);
  const iters = opts.smoothLine ?? 6;
  // Lines drawn with the path tool: their vertices are laid exactly onto the straight strokes between the points
  // set by hand and stay there (no smoothing)
  // With an exact line (already laid on the surface) a vertex may only move a small fraction of an edge onto its
  // stroke plane and is not held back from smoothing: large moves onto nearly grazing planes pull the edge off the line
  let pinned = opts.paths && opts.paths.length ? snapToPaths(T0, T, vn, loops, opts.paths, opts.exactLine ? 0.25 : Infinity) : null;
  // Brush strokes: their real round edge instead of the staircase of whole triangles
  if (opts.brushes && opts.brushes.length) {
    const bm = snapToBrush(T0, T, vn, loops, opts.brushes, pinned);
    if (bm && bm.size) { if (pinned) for (const v of bm) pinned.add(v); else pinned = bm; }
  }
  for (let it = 0; it < iters; it++) for (const loop of loops) {
    const n = loop.length; const upd = [];
    for (let i = 0; i < n; i++) {
      const v = loop[i], a = loop[(i + n - 1) % n], b = loop[(i + 1) % n];
      const p = [T.pos[v * 3], T.pos[v * 3 + 1], T.pos[v * 3 + 2]];
      const avg = [(T.pos[a * 3] + T.pos[b * 3]) / 2, (T.pos[a * 3 + 1] + T.pos[b * 3 + 1]) / 2, (T.pos[a * 3 + 2] + T.pos[b * 3 + 2]) / 2];
      const nn = [vn[v * 3], vn[v * 3 + 1], vn[v * 3 + 2]];
      let d = mul(sub(avg, p), 0.5);
      d = sub(d, mul(nn, dot(d, nn)));
      upd.push([v, d]);
    }
    for (const [v, d] of upd) {
      if (pinned && pinned.has(v)) continue;
      const o = [T0.pos[v * 3], T0.pos[v * 3 + 1], T0.pos[v * 3 + 2]];
      let np = add([T.pos[v * 3], T.pos[v * 3 + 1], T.pos[v * 3 + 2]], d);
      const off = sub(np, o); const l = len(off);
      if (l > maxMove) np = add(o, mul(off, maxMove / l));
      T.pos[v * 3] = np[0]; T.pos[v * 3 + 1] = np[1]; T.pos[v * 3 + 2] = np[2];
    }
  }
  const extra = { base: T.pos.length / 3, list: [] };
  const caps = loops.map((l) => ({ loop: l, ...capLoop(T, l, extra) }));
  // A soap film that runs through the selected surface (a line round a deep fold such as the corner of a mouth)
  // would give the material there to both parts, and a cut within the body of an already cut part (opts.wall)
  // would lose that part of the selection. Such a cap
  // starts with a wall into the material along one pull axis; the wall gets deeper until the film stays clear.
  const plain = caps.map((c, i) => {
    if (!opts.wall || !c.tris.some((t) => t.some((v) => v >= extra.base)) || !filmCrossesSelection(T, lab, c.tris, extra, loops[i])) return null;
    // a selection lying below its line (a recess, the pocket of an earlier cut) is handled as a sunken cut instead;
    // a film that only grazes the selection near the line (a small dome) needs no wall
    const ms = lab && measureSunken({ T, extra, lab }, c);
    if (!ms || isSunken(ms) || ms.deep < COLLAR_MIN_AREA) return null;
    // deeper than 2 mm only for a large line (a model printed big): at most a small share of the line's size
    const LP = loops[i].map((v) => [T.pos[v * 3], T.pos[v * 3 + 1], T.pos[v * 3 + 2]]), cm = mul(LP.reduce((q, p) => add(q, p), [0, 0, 0]), 1 / LP.length);
    const dMax = Math.max(COLLAR_DEPTH, COLLAR_SHARE * 2 * Math.max(...LP.map((p) => len(sub(p, cm)))));
    const b0 = extra.list.length; let c2 = null;
    for (let d = COLLAR_DEPTH; d <= dMax; d *= 2) {
      extra.list.length = b0;
      c2 = capLoop(T, loops[i], extra, d);
      if (!filmCrossesSelection(T, lab, c2.filmTris || c2.tris, extra, loops[i])) break;
    }
    caps[i] = { loop: loops[i], ...c2 };
    return c;
  });
  orientCaps(T0, lab, caps); orientCaps(T0, lab, plain.filter(Boolean));
  const plan = { loops, caps, extra, lab, T };
  // A detail standing on a smooth surface is cut flush with that surface (see attachSupport)
  // or, if chosen, on a plane with an adjustable depth
  if ((opts.flush || opts.face === 'plane') && T0.cen) attachSupport(T0, plan, opts);
  // a cut flush with the surface around it takes that surface as its cut face and keeps the plain film
  caps.forEach((c, i) => {
    if (!plain[i] || !c.flush || c.flush.sunk) return;
    const keep = { flush: c.flush, pf: c.pf, pf0: c.pf0, flushTris: c.flushTris, flushLine: c.flushLine, flushTop: c.flushTop, flushSolid: c.flushSolid, noStub: c.noStub, flatNoStub: c.flatNoStub, columnCut: c.columnCut };
    for (const k of Object.keys(c)) delete c[k];
    Object.assign(c, plain[i], keep);
  });
  return plan;
}
// The stub of a planned cut worked out again with new settings (the selection and its separation lines stay)
export function restubPlan(T0, plan, opts) {
  for (const cap of plan.caps) {
    if (cap.flush) cap.pf = cap.pf0;
    cap.flush = null; cap.columnCut = false; cap.flushTris = cap.flushLine = cap.flushTop = cap.flushSolid = null;
  }
  if ((opts.flush || opts.face === 'plane') && T0.cen) attachSupport(T0, plan, opts);
  return plan;
}
// Straight strokes of the path tool. Each stroke from A to B lies in the plane through A and B that stands upright
// on the surface (normal n, see pathPlaneNormal). Every line vertex near a stroke is moved within its tangent plane
// onto that plane, as far as no triangle around it flips; the vertex nearest to a point set by hand is moved onto
// the point itself. Returns the set of moved vertices.
export function pathPlaneNormal(T, s, t, pa = null, pb = null) {
  const vn = T.vn || (T.vn = vertexNormals(T)), P = T.pos;
  const A = pa || [P[s * 3], P[s * 3 + 1], P[s * 3 + 2]], B = pb || [P[t * 3], P[t * 3 + 1], P[t * 3 + 2]];
  const bx = B[0] - A[0], by = B[1] - A[1], bz = B[2] - A[2];
  const nx = vn[s * 3] + vn[t * 3], ny = vn[s * 3 + 1] + vn[t * 3 + 1], nz = vn[s * 3 + 2] + vn[t * 3 + 2];
  const cx = by * nz - bz * ny, cy = bz * nx - bx * nz, cz = bx * ny - by * nx, cl = Math.hypot(cx, cy, cz);
  return cl > 1e-9 ? [cx / cl, cy / cl, cz / cl, A[0], A[1], A[2]] : null;
}
// Move point p (vertex normal m) within its tangent plane onto the plane (a, n); null if that is not possible
export function ontoPathPlane(p, m, a, n) {
  const d = dot(sub(p, a), n), t = sub(n, mul(m, dot(n, m))), tn = dot(t, n);
  if (tn < 0.05) return null;
  return sub(p, mul(t, d / tn));
}
// The stroke from a to b as drawn: where its plane (normal n) crosses the triangles around the given vertices
// (the stroke's path over the mesh, plus two rings of faces), clipped to the stretch between a and b and kept on
// the near side of the model. Returns line segment pairs, lifted by lift along the face normals.
// Faces around each vertex (cached on the mesh)
export function vertexFaces(T) {
  if (T.vfc) return T.vfc;
  const nV = T.pos.length / 3, off = new Uint32Array(nV + 1);
  for (let i = 0; i < T.nT * 3; i++) off[T.tri[i] + 1]++;
  for (let v = 0; v < nV; v++) off[v + 1] += off[v];
  const fill = off.slice(0, nV), f = new Uint32Array(T.nT * 3);
  for (let i = 0; i < T.nT * 3; i++) f[fill[T.tri[i]]++] = (i / 3) | 0;
  return (T.vfc = { off, f });
}
export function strokeCurve(T, a, b, n, verts, lift = 0) {
  const ab = sub(b, a), L2 = dot(ab, ab); if (L2 < 1e-12) return new Float32Array(0);
  const vn = T.vn || (T.vn = vertexNormals(T));
  const VF = vertexFaces(T), faces = new Set();
  for (const v of verts) for (let i = VF.off[v]; i < VF.off[v + 1]; i++) faces.add(VF.f[i]);
  for (let r = 0; r < 2; r++) for (const f of [...faces]) for (let k = 0; k < 3; k++) { const g = T.nbr[f * 3 + k]; if (g >= 0) faces.add(g); }
  const far = Math.max(0.36 * L2, Math.pow(3 * (T.refLen || 0.5), 2)), segs = [];
  const P = (v) => [T.pos[v * 3], T.pos[v * 3 + 1], T.pos[v * 3 + 2]], N = (v) => [vn[v * 3], vn[v * 3 + 1], vn[v * 3 + 2]];
  const tOf = (p) => dot(sub(p, a), ab) / L2;
  for (const f of faces) {
    const I = [T.tri[f * 3], T.tri[f * 3 + 1], T.tri[f * 3 + 2]], V = I.map(P), d = V.map((p) => dot(sub(p, a), n) || 1e-12);
    const cut = [];
    for (let k = 0; k < 3; k++) {
      const j = (k + 1) % 3; if ((d[k] > 0) === (d[j] > 0)) continue;
      const u = d[k] / (d[k] - d[j]);
      cut.push({ p: add(V[k], mul(sub(V[j], V[k]), u)), m: add(mul(N(I[k]), 1 - u), mul(N(I[j]), u)), key: Math.min(I[k], I[j]) + ',' + Math.max(I[k], I[j]) });
    }
    if (cut.length !== 2) continue;
    const [p, q] = cut, tp = tOf(p.p), tq = tOf(q.p);
    if ((tp < 0 && tq < 0) || (tp > 1 && tq > 1)) continue;
    const m = mul(add(p.p, q.p), 0.5), tm = Math.max(0, Math.min(1, tOf(m))), off = sub(sub(m, a), mul(ab, tm));
    if (dot(off, off) > far) continue;
    segs.push({ p, q, tp, tq, f });
  }
  if (!segs.length) return new Float32Array(0);
  // Start in the face nearest to a and follow the crossing from face to face in both directions until it leaves
  // the stretch between a and b: one connected curve, never a piece of another sheet of the surface nearby
  let f0 = -1, bd = Infinity;
  for (const sg of segs) { const dd = Math.min(len(sub(sg.p.p, a)), len(sub(sg.q.p, a))); if (dd < bd) { bd = dd; f0 = sg.f; } }
  const dist = (v) => dot(sub(P(v), a), n) || 1e-12;
  const cross = (f, k) => { const i = T.tri[f * 3 + k], j = T.tri[f * 3 + (k + 1) % 3], di = dist(i), dj = dist(j); if ((di > 0) === (dj > 0)) return null; const u = di / (di - dj); const p = add(P(i), mul(sub(P(j), P(i)), u)); return { p, m: add(mul(N(i), 1 - u), mul(N(j), u)), t: tOf(p) }; };
  const walk = (f, kIn) => {
    const pts = []; const seen = new Set();
    for (let step = 0; step < 200000 && f >= 0 && !seen.has(f); step++) {
      seen.add(f); let kOut = -1, x = null;
      for (let k = 0; k < 3; k++) { if (k === kIn) continue; const c = cross(f, k); if (c) { kOut = k; x = c; break; } }
      if (!x) break; pts.push(x);
      if (x.t < -0.001 || x.t > 1.001) break;
      const g = T.nbr[f * 3 + kOut]; if (g < 0) break;
      kIn = -1; for (let k = 0; k < 3; k++) if (T.nbr[g * 3 + k] === f) kIn = k; f = g;
    }
    return pts;
  };
  const ks = []; for (let k = 0; k < 3; k++) if (cross(f0, k)) ks.push(k);
  if (ks.length !== 2) return new Float32Array(0);
  let A = walk(f0, ks[0]), B = walk(f0, ks[1]);
  // A starts with the crossing on edge ks[1] (leaving f0 there), B with the one on ks[0]
  if ((A.length ? A[A.length - 1].t : 0) < (B.length ? B[B.length - 1].t : 0)) [A, B] = [B, A];
  const chain = [...B.reverse(), ...A];
  const out = [];
  const lerp = (x, y, t) => { const u = (t - x.t) / (y.t - x.t); return { p: add(x.p, mul(sub(y.p, x.p), u)), m: add(x.m, mul(sub(y.m, x.m), u)), t }; };
  for (let i = 0; i + 1 < chain.length; i++) {
    let x = chain[i], y = chain[i + 1];
    if ((x.t < 0 && y.t < 0) || (x.t > 1 && y.t > 1)) continue;
    if (x.t < 0) x = lerp(x, y, 0); else if (x.t > 1) x = lerp(x, y, 1);
    if (y.t < 0) y = lerp(x, y, 0); else if (y.t > 1) y = lerp(x, y, 1);
    for (const z of [x, y]) { const l = len(z.m) || 1; out.push(...add(z.p, mul(z.m, lift / l))); }
  }
  return Float32Array.from(out);
}
// ---------- Path tool: split the triangles along the strokes ----------
// Every stroke from point A to point B is the curve where its plane crosses the surface. The triangles it passes
// through are split along that curve, so the line consists of real edges of the mesh: selection, preview and cut
// then follow it exactly instead of the nearest triangle edges. The points set by hand become vertices (moved
// slightly into their triangle if they lie almost on an edge). Returns the new mesh arrays, the parent face of every
// new face and per path the closed vertex loop, or null if a stroke cannot be followed (the caller keeps the old
// mesh then).
function closestOnTri(p, a, b, c) {
  const ab = sub(b, a), ac = sub(c, a), n = cross(ab, ac), nn = dot(n, n); if (nn < 1e-30) return null;
  // barycentric coordinates of the projection, clamped into the triangle
  const ap = sub(p, a), q = sub(ap, mul(n, dot(ap, n) / nn));
  const d00 = dot(ab, ab), d01 = dot(ab, ac), d11 = dot(ac, ac), d20 = dot(q, ab), d21 = dot(q, ac), den = d00 * d11 - d01 * d01;
  let v = (d11 * d20 - d01 * d21) / den, w = (d00 * d21 - d01 * d20) / den, u = 1 - v - w;
  const lo = 0.02; u = Math.max(u, lo); v = Math.max(v, lo); w = Math.max(w, lo); const sm = u + v + w; u /= sm; v /= sm; w /= sm;
  const x = add(add(mul(a, u), mul(b, v)), mul(c, w));
  return { x, d: len(sub(x, p)) };
}
// Agreement of two selections on a mesh, weighted by face area: shared area over joint area (0..1)
export function labelOverlap(T, a, b) {
  let both = 0, any = 0;
  for (let f = 0; f < T.nT; f++) { if (!a[f] && !b[f]) continue; const w = T.area ? T.area[f] : 1; any += w; if (a[f] && b[f]) both += w; }
  return any > 0 ? both / any : 1;
}
export function splitAlongPaths(T, paths) {
  const P0 = T.pos, nV0 = P0.length / 3, VF = vertexFaces(T);
  const P = (v) => (v < nV0 ? [P0[v * 3], P0[v * 3 + 1], P0[v * 3 + 2]] : extra[v - nV0]);
  const extra = [], addV = (x) => { extra.push(x); return nV0 + extra.length - 1; };
  const edgePts = new Map(), pieces = new Map(), loops = [];
  const ekey = (a, b) => (a < b ? a * nV0 + b : b * nV0 + a);
  const edgePoint = (a, b, u) => {
    // point on edge a-b at u (from a); kept away from the vertices so that no sliver triangles appear
    u = Math.min(0.98, Math.max(0.02, u));
    const k = ekey(a, b), uu = a < b ? u : 1 - u; let l = edgePts.get(k); if (!l) edgePts.set(k, (l = []));
    for (const e of l) if (Math.abs(e.u - uu) < 1e-7) return e.id;
    const id = addV(add(P(a), mul(sub(P(b), P(a)), u))); l.push({ u: uu, id }); return id;
  };
  const piece = (f, ids) => { let l = pieces.get(f); if (!l) pieces.set(f, (l = [])); l.push(ids); };
  // every path as its pieces in order: { a, b, f } runs from vertex a to vertex b through face f (f < 0: along an
  // edge of the mesh)
  const segsOf = [];
  let rough = 0;
  // Shortest way along the edges of the mesh from a corner of face A.f to a corner of face B.f, near the two points
  const edgeRoute = (A, B) => {
    const mid = mul(add(A.x, B.x), 0.5), reach = Math.max(3 * len(sub(B.x, A.x)), 16 * (T.refLen || 0)) + 1e-9;
    const dist = new Map(), prev = new Map(), done = new Set(), heap = [];
    // binary heap of [distance, vertex]
    const up = (i) => { while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
    const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
    const push = (v, d, from) => { if (dist.has(v) && dist.get(v) <= d) return; dist.set(v, d); prev.set(v, from); heap.push([d, v]); up(heap.length - 1); };
    for (let k = 0; k < 3; k++) { const v = T.tri[A.f * 3 + k]; push(v, len(sub(P(v), A.x)), -1); }
    const goal = new Map(); for (let k = 0; k < 3; k++) { const v = T.tri[B.f * 3 + k]; goal.set(v, len(sub(P(v), B.x))); }
    let best = -1, bd = Infinity;
    for (let it = 0; heap.length && it < 200000; it++) {
      const [d, v] = pop();
      if (done.has(v) || d > dist.get(v)) continue; done.add(v);
      if (d >= bd) break;
      if (goal.has(v) && d + goal.get(v) < bd) { bd = d + goal.get(v); best = v; }
      for (let i = VF.off[v]; i < VF.off[v + 1]; i++) {
        const f = VF.f[i];
        for (let k = 0; k < 3; k++) {
          const w = T.tri[f * 3 + k]; if (w === v || done.has(w)) continue;
          if (len(sub(P(w), mid)) > reach) continue;
          push(w, d + len(sub(P(w), P(v))), v);
        }
      }
    }
    if (best < 0) return null;
    const out = []; for (let v = best; v >= 0; v = prev.get(v)) out.push(v);
    return out.reverse();
  };
  // A point set by hand lies on the planes of both strokes that meet there. On the mesh it goes where the line
  // common to both planes (the view ray when both strokes are straight on the screen) meets the surface, so both
  // strokes start and end exactly in it; otherwise at the nearest point of the surface.
  const locate = (p, n1, n2) => {
    const v0 = nearestVertex(T, p); const cand = new Set();
    for (let i = VF.off[v0]; i < VF.off[v0 + 1]; i++) { const f = VF.f[i]; cand.add(f); for (let k = 0; k < 3; k++) { const g = T.nbr[f * 3 + k]; if (g >= 0) cand.add(g); } }
    for (const f of [...cand]) for (let k = 0; k < 3; k++) { const g = T.nbr[f * 3 + k]; if (g >= 0) cand.add(g); }
    const dir = cross(n1, n2), dl = len(dir);
    if (dl > 0.05) {
      const dr = mul(dir, 1 / dl); let hit = null;
      for (const f of cand) {
        const a = P(T.tri[f * 3]), b = P(T.tri[f * 3 + 1]), c = P(T.tri[f * 3 + 2]), e1 = sub(b, a), e2 = sub(c, a), h = cross(dr, e2), det = dot(e1, h);
        if (Math.abs(det) < 1e-14) continue;
        const sv = sub(p, a), u = dot(sv, h) / det, q = cross(sv, e1), v = dot(dr, q) / det, t = dot(e2, q) / det;
        if (u < -1e-9 || v < -1e-9 || u + v > 1 + 1e-9) continue;
        if (!hit || Math.abs(t) < Math.abs(hit.t)) hit = { f, x: add(p, mul(dr, t)), t };
      }
      if (hit) return hit;
    }
    let best = null;
    for (const f of cand) { const r = closestOnTri(p, P(T.tri[f * 3]), P(T.tri[f * 3 + 1]), P(T.tri[f * 3 + 2])); if (r && (!best || r.d < best.d)) best = { f, x: r.x, d: r.d }; }
    return best;
  };
  for (const path of paths) {
    const n = path.pts.length; if (n < 3 || !path.nrm || path.nrm.some((q) => !q)) return null;
    const corners = path.pts.map((p, i) => locate(p, path.nrm[(i + n - 1) % n].slice(0, 3), path.nrm[i].slice(0, 3))); if (corners.some((c) => !c)) return null;
    const cid = corners.map((c) => addV(c.x));
    const segs = []; segsOf.push(segs);
    for (let i = 0; i < n; i++) {
      const A = corners[i], B = corners[(i + 1) % n], nr = path.nrm[i].slice(0, 3), a = A.x, ab = sub(B.x, a), L2 = dot(ab, ab);
      const dist = (v) => dot(sub(P(v), a), nr) || 1e-15;
      if (A.f === B.f) { segs.push({ a: cid[i], b: cid[(i + 1) % n], f: A.f }); continue; }
      // Walk from A's face to B's face along the section of the surface with the plane (nr through a). Nothing is
      // recorded unless B is reached.
      const walk = (nr, forward) => {
        const dist = (v) => dot(sub(P(v), a), nr) || 1e-15;
        const crossing = (f, k) => { const p = T.tri[f * 3 + k], q = T.tri[f * 3 + (k + 1) % 3], dp = dist(p), dq = dist(q); if ((dp > 0) === (dq > 0)) return null; const u = dp / (dp - dq); return { p, q, u, t: dot(sub(add(P(p), mul(sub(P(q), P(p)), u)), a), ab) / L2 }; };
        const outs = []; for (let k = 0; k < 3; k++) { const c = crossing(A.f, k); if (c) outs.push({ k, c }); }
        if (outs.length !== 2) return null;
        let { k: kOut, c } = (outs[0].c.t > outs[1].c.t) === forward ? outs[0] : outs[1];
        let f = A.f; const cs = [], fs = [], seen = new Set();
        for (let step = 0; step < 200000; step++) {
          cs.push(c); fs.push(f);
          const g = T.nbr[f * 3 + kOut]; if (g < 0) return null;
          let kIn = -1; for (let k = 0; k < 3; k++) if (T.nbr[g * 3 + k] === f) kIn = k; if (kIn < 0) return null;
          f = g;
          if (f === B.f) return { cs, fs };
          const key = f * 3 + kIn; if (seen.has(key)) return null; seen.add(key);
          let nx = null; for (let k = 0; k < 3; k++) { if (k === kIn) continue; const cc = crossing(f, k); if (cc) { nx = { k, c: cc }; break; } }
          if (!nx || nx.c.t > 1.5 || nx.c.t < -0.5) return null;
          kOut = nx.k; c = nx.c;
        }
        return null;
      };
      // length of a section and its largest distance from the chord, to tell a section that took another branch of the surface
      const wayStat = (w) => { let t = 0, q = a, side = 0; for (const c of w.cs) { const x = add(P(c.p), mul(sub(P(c.q), P(c.p)), c.u)), u = Math.max(0, Math.min(1, dot(sub(x, a), ab) / (L2 || 1e-30))); side = Math.max(side, len(sub(x, add(a, mul(ab, u))))); t += len(sub(x, q)); q = x; } return { len: t + len(sub(B.x, q)), side }; };
      const tight = (m) => m.len <= 1.4 * len(ab) + (T.refLen || 0) && m.side <= 0.25 * len(ab) + 0.5 * (T.refLen || 0);
      const longWay = (m) => m.len > 2.0 * len(ab) + (T.refLen || 0) && m.side > 0.7 * len(ab) + (T.refLen || 0);
      // Planes through both end points (turned about the chord, the upright one first): the section that reaches the other end by
      // the shortest way. Without a reference section only short ways close to the chord count, with one (orig) any way that is
      // not a detour and shorter than that.
      const turnedWay = (orig) => {
        const ax = norm(ab), o = orig ? wayStat(orig) : null;
        const fnrm = (q) => { const x = P(T.tri[q * 3]), y = P(T.tri[q * 3 + 1]), z = P(T.tri[q * 3 + 2]); return norm(cross(sub(y, x), sub(z, x))); };
        const planes = [norm(cross(ab, add(fnrm(A.f), fnrm(B.f))))];
        if (len(ab) <= 16 * (T.refLen || 0) || orig) for (const deg of [10, -10, 20, -20, 35, -35, 50, -50, 70, -70, 90]) { const cs = Math.cos((deg * Math.PI) / 180), sn2 = Math.sin((deg * Math.PI) / 180); planes.push(add(mul(nr, cs), mul(cross(ax, nr), sn2))); }
        let best = null, bestL = Infinity;
        for (const nn of planes) {
          if (len(nn) < 0.5) continue;
          const w = walk(nn, true) || walk(nn, false); if (!w) continue;
          const m = wayStat(w);
          if (m.len < bestL && (orig ? !longWay(m) && m.len < o.len : tight(m))) { bestL = m.len; best = w; }
        }
        return best;
      };
      let r = walk(nr, true);
      if (r && longWay(wayStat(r))) {
        // the view plane reached the other end by a long detour (probably around a fold): look for a plane that connects the
        // two points by a short way; none: the section stays as it is
        const alt = turnedWay(r);
        if (alt) r = alt;
      }
      if (!r) {
        // The section of the view plane does not connect the two points (the line crosses a depth jump): bridge
        // them along the section of a plane through both points that stands upright on the surface
        const fn = (q) => { const x = P(T.tri[q * 3]), y = P(T.tri[q * 3 + 1]), z = P(T.tri[q * 3 + 2]); return norm(cross(sub(y, x), sub(z, x))); };
        const sn = add(fn(A.f), fn(B.f)), nr2 = norm(cross(ab, sn));
        if (len(nr2) > 0.5) r = walk(nr2, true) || walk(nr2, false);
      }
      if (!r) r = turnedWay(null);
      if (!r) {
        // Still no connected section (e.g. the stroke runs over a sharp rim): only this stroke follows the
        // triangle edges between the two points, the rest of the line stays exact
        const via = edgeRoute(A, B);
        if (!via) return null;
        rough++;
        segs.push({ a: cid[i], b: via[0], f: A.f });
        for (let j = 0; j + 1 < via.length; j++) segs.push({ a: via[j], b: via[j + 1], f: -1 });
        segs.push({ a: via[via.length - 1], b: cid[(i + 1) % n], f: B.f });
        continue;
      }
      const ids = r.cs.map((c) => edgePoint(c.p, c.q, c.u));
      r.fs.forEach((f, j) => segs.push({ a: j ? ids[j - 1] : cid[i], b: ids[j], f }));
      segs.push({ a: ids[ids.length - 1], b: cid[(i + 1) % n], f: B.f });
    }
  }
  const interior = (id) => id >= nV0 && !edgeOf.has(id);
  const edgeOf = new Map(); for (const [k, l] of edgePts) for (const e of l) edgeOf.set(e.id, k);
  const ringOf = (f) => {
    const tv = [T.tri[f * 3], T.tri[f * 3 + 1], T.tri[f * 3 + 2]], ring = [];
    for (let k = 0; k < 3; k++) {
      const a = tv[k], b = tv[(k + 1) % 3]; ring.push(a);
      const l = (edgePts.get(ekey(a, b)) || []).map((e) => ({ id: e.id, u: a < b ? e.u : 1 - e.u })).sort((x, y) => x.u - y.u);
      for (const e of l) ring.push(e.id);
    }
    return ring;
  };
  // A line that turns sharply right at a corner of a triangle can leave the triangle and come back into it, its
  // two passes crossing each other by a tiny amount; a point dragged across the line makes it cross itself too.
  // The smaller loop is taken out of the line (it runs straight through the triangle there), so the split does not
  // fail for the whole line because of one spot. Loops larger than a triangle are counted for a hint.
  let loopsCut = 0;
  const touched = new Set(); for (const segs of segsOf) for (const sg of segs) if (sg.f >= 0) touched.add(sg.f);
  for (let round = 0; round < 64 && untangle(); round++);
  function untangle() {
    // a path that passes through the same point twice (two crossings of an edge at the same spot) leaves a loop
    // between the two passes: the shorter part goes
    for (const segs of segsOf) {
      const m = segs.length, first = new Map();
      for (let k = 0; k < m; k++) {
        const v = segs[k].a, k0 = first.get(v);
        if (k0 === undefined) { first.set(v, k); continue; }
        let L1 = 0, L2 = 0; for (let j = 0; j < m; j++) { const l = len(sub(P(segs[j].a), P(segs[j].b))); if (j >= k0 && j < k) L1 += l; else L2 += l; }
        const inner = L1 <= L2;
        if (Math.min(L1, L2) > (L1 + L2) / 3) continue;
        if (Math.min(L1, L2) > 2 * (T.refLen || 0)) loopsCut++;
        const keep = inner ? [...segs.slice(0, k0), ...segs.slice(k)] : segs.slice(k0, k);
        segs.length = 0; for (const sg of keep) segs.push(sg);
        return true;
      }
    }
    const byFace = new Map();
    segsOf.forEach((segs, pi) => segs.forEach((sg, k) => { if (sg.f < 0) return; let l = byFace.get(sg.f); if (!l) byFace.set(sg.f, (l = [])); l.push({ pi, k0: k, k1: k, a: sg.a, b: sg.b }); }));
    for (const [f, list] of byFace) {
      if (list.length < 2) continue;
      // join pieces that meet at a point set by hand (consecutive pieces of one path)
      const ch = list.map((x) => ({ ...x }));
      for (let changed = true; changed;) {
        changed = false;
        for (let i = 0; i < ch.length && !changed; i++) for (let j = 0; j < ch.length && !changed; j++) {
          if (i === j || ch[i].pi !== ch[j].pi || ch[i].b !== ch[j].a || !interior(ch[j].a)) continue;
          ch[i].b = ch[j].b; ch[i].k1 = ch[j].k1; ch.splice(j, 1); changed = true;
        }
      }
      if (ch.length < 2) continue;
      const ring = ringOf(f), at = new Map(ring.map((v, i) => [v, i]));
      for (let i = 0; i < ch.length; i++) for (let j = i + 1; j < ch.length; j++) {
        const x = ch[i], y = ch[j];
        if (x.pi !== y.pi || !at.has(x.a) || !at.has(x.b) || !at.has(y.a) || !at.has(y.b)) continue;
        const lo = Math.min(at.get(x.a), at.get(x.b)), hi = Math.max(at.get(x.a), at.get(x.b));
        const inside = (v) => at.get(v) > lo && at.get(v) < hi;
        if (inside(y.a) === inside(y.b) || y.a === x.a || y.a === x.b || y.b === x.a || y.b === x.b) continue;
        if (prune(f, x, y)) return true;
      }
    }
    return false;
  }
  // Remove the shorter of the two stretches between the crossing passes x and y through face f, if it is small
  function prune(f, x, y) {
    const segs = segsOf[x.pi], m = segs.length, len3 = (a, b) => len(sub(P(a), P(b)));
    const stretch = (from, to) => { let L = 0, c = 0; for (let k = from; k !== to; k = (k + 1) % m) { L += len3(segs[k].a, segs[k].b); if (++c > m) break; } return { L, c }; };
    // inner stretch after x up to y, and after y around to x
    const s1 = stretch((x.k1 + 1) % m, y.k0), s2 = stretch((y.k1 + 1) % m, x.k0);
    const [first, second, st] = s1.L <= s2.L ? [x, y, s1] : [y, x, s2];
    const tv = [T.tri[f * 3], T.tri[f * 3 + 1], T.tri[f * 3 + 2]];
    const size = Math.max(len3(tv[0], tv[1]), len3(tv[1], tv[2]), len3(tv[2], tv[0]));
    const total = stretch(0, m - 1).L + len3(segs[m - 1].a, segs[m - 1].b);
    if (st.c > m / 2 || st.L > total / 3) return false;
    if (st.L > 2 * size) loopsCut++;
    const out = [];
    for (let k = (second.k1 + 1) % m, c = 0; k !== first.k0 && c < m; k = (k + 1) % m, c++) out.push(segs[k]);
    out.push({ a: segs[first.k0].a, b: segs[second.k1].b, f });
    segs.length = 0; for (const sg of out) segs.push(sg);
    return true;
  }
  for (const segs of segsOf) {
    for (const sg of segs) if (sg.f >= 0 && sg.a !== sg.b) piece(sg.f, [sg.a, sg.b]);
    const loop = segs.map((sg) => sg.a);
    loops.push(loop.filter((v, i) => v !== loop[(i + 1) % loop.length]));
  }
  // Split every face the strokes pass through: its outline with the new edge points, cut along the chords
  const newTri = [], parent = [], drop = new Set([...touched, ...pieces.keys()]);
  for (const f of drop) {
    const list = pieces.get(f) || [];
    // join pieces that meet at a point set by hand into one chord from edge to edge
    let chords = list.map((x) => x.slice());
    for (let changed = true; changed;) {
      changed = false;
      for (let i = 0; i < chords.length && !changed; i++) for (let j = 0; j < chords.length && !changed; j++) {
        if (i === j) continue; const x = chords[i], y = chords[j];
        if (x[x.length - 1] === y[0] && interior(y[0])) { chords[i] = [...x, ...y.slice(1)]; chords.splice(j, 1); changed = true; }
      }
    }
    if (chords.some((ch) => interior(ch[0]) || interior(ch[ch.length - 1]))) return null;
    const tv = [T.tri[f * 3], T.tri[f * 3 + 1], T.tri[f * 3 + 2]], ring = ringOf(f);
    if (!chords.length) {
      // no line through it any more (a loop taken out), only points on its edges: a fan around its centre, so no
      // flat triangles appear along the edges
      if (ring.length === 3) { newTri.push(tv[0], tv[1], tv[2]); parent.push(f); continue; }
      const c = addV(mul(add(add(P(tv[0]), P(tv[1])), P(tv[2])), 1 / 3));
      for (let i = 0; i < ring.length; i++) { newTri.push(ring[i], ring[(i + 1) % ring.length], c); parent.push(f); }
      continue;
    }
    let polys = [ring];
    for (const ch of chords) {
      const s0 = ch[0], s1 = ch[ch.length - 1], mid = ch.slice(1, -1);
      const pi = polys.findIndex((pg) => pg.includes(s0) && pg.includes(s1)); if (pi < 0) return null;
      const pg = polys[pi], i0 = pg.indexOf(s0), i1 = pg.indexOf(s1), m = pg.length;
      const arc = (from, to) => { const out = []; for (let i = from; ; i = (i + 1) % m) { out.push(pg[i]); if (i === to) break; } return out; };
      polys.splice(pi, 1, [...arc(i0, i1), ...mid.slice().reverse()], [...arc(i1, i0), ...mid]);
    }
    // triangulate the pieces in the plane of the face, keeping its orientation
    const A = P(tv[0]), fn = cross(sub(P(tv[1]), A), sub(P(tv[2]), A)), ux = norm(sub(P(tv[1]), A)), uy = norm(cross(fn, ux));
    for (const pg of polys) {
      if (pg.length < 3) continue;
      const q2 = pg.map((v) => { const d = sub(P(v), A); return [dot(d, ux), dot(d, uy)]; });
      const tris = pg.length === 3 ? [[0, 1, 2]] : earClip(q2); if (!tris) return null;
      for (const t of tris) {
        let a = pg[t[0]], b = pg[t[1]], c = pg[t[2]];
        if (dot(cross(sub(P(b), P(a)), sub(P(c), P(a))), fn) < 0) [b, c] = [c, b];
        newTri.push(a, b, c); parent.push(f);
      }
    }
  }
  const nT = T.nT - drop.size + parent.length, tri = new Uint32Array(nT * 3), par = new Int32Array(nT);
  let j = 0;
  for (let f = 0; f < T.nT; f++) { if (drop.has(f)) continue; tri[j * 3] = T.tri[f * 3]; tri[j * 3 + 1] = T.tri[f * 3 + 1]; tri[j * 3 + 2] = T.tri[f * 3 + 2]; par[j++] = f; }
  for (let i = 0; i < parent.length; i++, j++) { tri[j * 3] = newTri[i * 3]; tri[j * 3 + 1] = newTri[i * 3 + 1]; tri[j * 3 + 2] = newTri[i * 3 + 2]; par[j] = parent[i]; }
  const pos = new Float32Array((nV0 + extra.length) * 3); pos.set(P0.length === pos.length ? P0 : P0);
  extra.forEach((x, i) => { pos[(nV0 + i) * 3] = x[0]; pos[(nV0 + i) * 3 + 1] = x[1]; pos[(nV0 + i) * 3 + 2] = x[2]; });
  return { pos, tri, parent: par, loops, loopsCut, rough };
}
function pathPlanes(paths) {
  const planes = [];
  for (const path of paths) {
    const n = path.pts.length; if (n < 2 || !path.nrm) continue;
    for (let i = 0; i < n; i++) {
      const a = path.pts[i], b = path.pts[(i + 1) % n], nr = path.nrm[i]; if (!nr) continue;
      const ab = sub(b, a), L2 = dot(ab, ab); if (L2 < 1e-12) continue;
      planes.push({ a, ab, L2, n: nr.slice(0, 3) });
    }
  }
  return planes;
}
// Nearest stroke plane to p (only strokes p lies beside, on the near side of the model) and the distance to it
function nearestPlane(planes, p) {
  let best = null, bd = Infinity;
  for (const pl of planes) {
    const ap = sub(p, pl.a), t = dot(ap, pl.ab) / pl.L2; if (t < -0.02 || t > 1.02) continue;
    const tc = Math.max(0, Math.min(1, t)), off = sub(ap, mul(pl.ab, tc));
    if (dot(off, off) > 0.36 * pl.L2) continue;
    const d = Math.abs(dot(ap, pl.n)); if (d < bd) { bd = d; best = pl; }
  }
  return { pl: best, d: bd };
}
// Before the line is laid onto the strokes: where it zigzags around a single triangle (three line vertices in a
// row form a face and the middle one sticks out from the stroke), that face goes to the other side, so the line
// runs along its third edge. Otherwise the face would collapse when its three vertices are moved onto the stroke.
function trimPathEars(T, lab, paths) {
  const planes = pathPlanes(paths); if (!planes.length) return lab;
  const out = Uint8Array.from(lab), tol = Math.max(2 * (T.refLen || 0.5), 0.02); let total = 0;
  const P = (v) => [T.pos[v * 3], T.pos[v * 3 + 1], T.pos[v * 3 + 2]];
  for (let pass = 0; pass < 4; pass++) {
    const loops = boundaryLoops(T, out); let flips = 0;
    const onLoop = new Map(); for (const loop of loops) loop.forEach((v, i) => onLoop.set(v, [loop, i]));
    const faceOf = new Map();
    for (let f = 0; f < T.nT; f++) {
      const a = T.tri[f * 3], b = T.tri[f * 3 + 1], c = T.tri[f * 3 + 2];
      if (onLoop.has(a) && onLoop.has(b) && onLoop.has(c)) for (const k of [[a, b, c], [b, c, a], [c, a, b]]) faceOf.set(`${Math.min(k[1], k[2])},${Math.max(k[1], k[2])},${k[0]}`, f);
    }
    const done = new Set();
    for (const loop of loops) {
      const n = loop.length; if (n < 5) continue;
      for (let i = 0; i < n; i++) {
        const a = loop[(i + n - 1) % n], b = loop[i], c = loop[(i + 1) % n];
        if (done.has(a) || done.has(b) || done.has(c)) continue;
        const f = faceOf.get(`${Math.min(a, c)},${Math.max(a, c)},${b}`); if (f === undefined) continue;
        const db = nearestPlane(planes, P(b)); if (!db.pl || db.d > tol) continue;
        const da = Math.abs(dot(sub(P(a), db.pl.a), db.pl.n)), dc = Math.abs(dot(sub(P(c), db.pl.a), db.pl.n));
        if (db.d <= Math.max(da, dc)) continue;
        out[f] = out[f] ? 0 : 1; done.add(a); done.add(b); done.add(c); flips++;
      }
    }
    total += flips; if (!flips) break;
  }
  return total ? out : lab;
}
// Moving line vertices without folding the surface: a vertex may move as far as all faces around it keep their
// orientation and at least a fifth of their area (the move is shortened step by step otherwise). put(v, q)
// returns the share of the way that was possible (0 = not moved); moved collects the vertices that moved.
function lineMover(T0, T, loops) {
  const nV = T0.pos.length / 3, onLoop = new Uint8Array(nV), around = new Map(), moved = new Set();
  for (const loop of loops) for (const v of loop) onLoop[v] = 1;
  for (let f = 0; f < T0.nT; f++) for (let k = 0; k < 3; k++) {
    const v = T0.tri[f * 3 + k]; if (!onLoop[v]) continue;
    let l = around.get(v); if (!l) around.set(v, (l = [])); l.push(f);
  }
  const triN = (f) => { const a = T.tri[f * 3], b = T.tri[f * 3 + 1], c = T.tri[f * 3 + 2]; const A = [T.pos[a * 3], T.pos[a * 3 + 1], T.pos[a * 3 + 2]]; return cross(sub([T.pos[b * 3], T.pos[b * 3 + 1], T.pos[b * 3 + 2]], A), sub([T.pos[c * 3], T.pos[c * 3 + 1], T.pos[c * 3 + 2]], A)); };
  const put = (v, q) => {
    const fs = around.get(v) || [], before = fs.map(triN), o = [T.pos[v * 3], T.pos[v * 3 + 1], T.pos[v * 3 + 2]];
    for (let f = 1; f > 0.1; f *= 0.5) {
      const np = add(o, mul(sub(q, o), f)); T.pos[v * 3] = np[0]; T.pos[v * 3 + 1] = np[1]; T.pos[v * 3 + 2] = np[2];
      if (fs.every((g, i) => { const n1 = triN(g), a0 = len(before[i]); return a0 < 1e-12 || (dot(n1, before[i]) > 0 && len(n1) > 0.2 * a0); })) { moved.add(v); return f; }
    }
    T.pos[v * 3] = o[0]; T.pos[v * 3 + 1] = o[1]; T.pos[v * 3 + 2] = o[2]; return 0;
  };
  return { put, moved };
}
function snapToPaths(T0, T, vn, loops, paths, stepFrac = Infinity) {
  const planes = pathPlanes(paths);
  if (!planes.length) return null;
  const { put: tryPut, moved } = lineMover(T0, T, loops);
  const tol = Math.max(2 * (T0.refLen || 0.5), 0.02), maxStep = stepFrac * (T0.refLen || 0.5);
  let rest = [];
  const small = (v, q) => Math.hypot(q[0] - T0.pos[v * 3], q[1] - T0.pos[v * 3 + 1], q[2] - T0.pos[v * 3 + 2]) <= maxStep;
  const P = (v) => [T0.pos[v * 3], T0.pos[v * 3 + 1], T0.pos[v * 3 + 2]];
  for (const loop of loops) for (const v of loop) {
    const p = P(v), { pl: best, d: bd } = nearestPlane(planes, p);
    if (!best || bd > tol) continue;
    const q = ontoPathPlane(p, [vn[v * 3], vn[v * 3 + 1], vn[v * 3 + 2]], best.a, best.n);
    if (!q || !small(v, q)) continue;
    if (tryPut(v, q) < 1) rest.push([v, best]);
  }
  // Vertices that could not go all the way: try again once their neighbours have moved
  for (let pass = 0; pass < 3 && rest.length; pass++) {
    rest = rest.filter(([v, pl]) => { const q = ontoPathPlane([T.pos[v * 3], T.pos[v * 3 + 1], T.pos[v * 3 + 2]], [vn[v * 3], vn[v * 3 + 1], vn[v * 3 + 2]], pl.a, pl.n); return q && small(v, q) && tryPut(v, q) < 1; });
  }
  // The points set by hand: exact corners of the line
  const r2 = Math.pow(3 * (T0.refLen || 0.5), 2);
  for (const path of paths) for (const c of path.pts) {
    let bv = -1, bd = r2;
    for (const loop of loops) for (const v of loop) { const d = sub(P(v), c), dd = dot(d, d); if (dd < bd) { bd = dd; bv = v; } }
    if (bv >= 0 && small(bv, c)) tryPut(bv, c);
  }
  return stepFrac < Infinity ? null : moved;
}
// Brush strokes as a signed distance: each stroke is a chain of capsules of radius r through its brush points,
// exactly as brushOnFine paints it on the original. Negative inside the painted area, positive outside; erasing
// strokes cut their capsules away, later strokes win. A stroke only has a say within reach of its edge; where
// no stroke does, the result is null (the magic wand or lasso decides there). After a call, fn.grad holds the
// direction of increasing distance at that point.
export function brushDistance(brushes, reach) {
  const list = [];
  for (const b of brushes || []) {
    const S = b && b.stamps; if (!S || !S.length || !(b.r > 0)) continue;
    list.push({ f: strokeField(S, b.r, reach), sub: b.op === 'sub' });
  }
  if (!list.length) return null;
  const grad = [0, 0, 1];
  const fn = (x, y, z) => {
    let phi = null;
    for (const b of list) {
      const d = b.f(x, y, z); if (d === null) continue;
      const s = b.sub ? -d : d;
      if (phi === null || (b.sub ? s > phi : s < phi)) {
        phi = s; const c = b.f.c, k = (b.sub ? -1 : 1) / (b.f.dist || 1);
        grad[0] = (x - c[0]) * k; grad[1] = (y - c[1]) * k; grad[2] = (z - c[2]) * k;
      }
    }
    return phi;
  };
  fn.grad = grad;
  return fn;
}
// Distance from a point to one brush stroke minus its radius: negative inside the painted band, positive
// outside, null farther than reach outside the edge. The stroke is a chain of capsules through its brush points;
// every segment is entered in the cells of a grid that its padded box touches, so a lookup only checks the
// segments of one cell. After a call, fn.c holds the closest point on the stroke and fn.dist the distance to it.
export function strokeField(stamps, r, reach) {
  const e = r + reach, n0 = stamps.length;
  // cells a third of the reach: a segment is entered in more cells, a lookup finds fewer segments
  let sl = 0; for (let i = 1; i < n0; i++) sl += Math.hypot(stamps[i][0] - stamps[i - 1][0], stamps[i][1] - stamps[i - 1][1], stamps[i][2] - stamps[i - 1][2]);
  const cs = Math.max(e / 3, n0 > 1 ? sl / (n0 - 1) : 0, 1e-6);
  const key = (i, j, k) => ((i * 73856093) ^ (j * 19349663) ^ (k * 83492791)) | 0;
  const cells = new Map(), wide = [];
  // Segments are entered as the stroke grows (a stroke still being painted gets new brush points); the last
  // segment of the previous state is entered again because it ended in a single point
  let done = 0;
  const register = () => {
    const n = stamps.length;
    for (let i = Math.max(0, done - 1); i < n; i++) {
      const a = stamps[i], b = stamps[Math.min(i + 1, n - 1)];
      const lo = [0, 1, 2].map((k) => Math.floor((Math.min(a[k], b[k]) - e) / cs)), hi = [0, 1, 2].map((k) => Math.floor((Math.max(a[k], b[k]) + e) / cs));
      if ((hi[0] - lo[0] + 1) * (hi[1] - lo[1] + 1) * (hi[2] - lo[2] + 1) > 512) { wide.push(i); continue; }
      for (let x = lo[0]; x <= hi[0]; x++) for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) {
        const kk = key(x, y, z); let c = cells.get(kk); if (!c) { c = []; cells.set(kk, c); } if (c[c.length - 1] !== i) c.push(i);
      }
    }
    done = n;
  };
  register();
  const c = [0, 0, 0];
  const seg = (i, x, y, z, best) => {
    const n = stamps.length, a = stamps[i], b = stamps[Math.min(i + 1, n - 1)];
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], L2 = ux * ux + uy * uy + uz * uz;
    let t = L2 > 0 ? ((x - a[0]) * ux + (y - a[1]) * uy + (z - a[2]) * uz) / L2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
    const px = a[0] + ux * t, py = a[1] + uy * t, pz = a[2] + uz * t, dd = (x - px) ** 2 + (y - py) ** 2 + (z - pz) ** 2;
    if (dd < best) { c[0] = px; c[1] = py; c[2] = pz; return dd; }
    return best;
  };
  const fn = (x, y, z) => {
    if (stamps.length !== done) register();
    let best = Infinity;
    const list = cells.get(key(Math.floor(x / cs), Math.floor(y / cs), Math.floor(z / cs)));
    if (list) for (let j = 0; j < list.length; j++) best = seg(list[j], x, y, z, best);
    for (let j = 0; j < wide.length; j++) best = seg(wide[j], x, y, z, best);
    if (best === Infinity) return null;
    const dist = Math.sqrt(best), d = dist - r;
    if (d > reach) return null;
    fn.dist = dist; return d;
  };
  fn.c = c; fn.dist = 0;
  return fn;
}
// Exact display of the selection inside one triangle with brush strokes on top: the triangle is divided into a
// regular grid of small triangles about h in size, a signed value is sampled at the grid points (negative =
// selected: the base label, then each stroke added or cut away) and every small triangle is clipped where the
// value crosses zero. Selected parts go into fill (positions and normals, lifted along the normal), the edge into
// line. Triangles the edge does not come near are taken whole or not at all.
export function strokePatch(T, f, vn, strokes, baseIn, h, lift, liftLine, fill, line) {
  const BIG = 1e9;
  const val = (x, y, z) => {
    let v = baseIn ? -BIG : BIG;
    for (const s of strokes) { let d = s.f(x, y, z); if (d === null) continue; v = s.sub ? Math.max(v, -d) : Math.min(v, d); }
    return v;
  };
  const ia = T.tri[f * 3], ib = T.tri[f * 3 + 1], ic = T.tri[f * 3 + 2], P = T.pos;
  const A = [P[ia * 3], P[ia * 3 + 1], P[ia * 3 + 2]], B = [P[ib * 3], P[ib * 3 + 1], P[ib * 3 + 2]], C = [P[ic * 3], P[ic * 3 + 1], P[ic * 3 + 2]];
  const NA = [vn[ia * 3], vn[ia * 3 + 1], vn[ia * 3 + 2]], NB = [vn[ib * 3], vn[ib * 3 + 1], vn[ib * 3 + 2]], NC = [vn[ic * 3], vn[ic * 3 + 1], vn[ic * 3 + 2]];
  const L = Math.sqrt(Math.max(dist2(A, B), dist2(B, C), dist2(C, A)));
  const push = (out, p, nr, l) => { out.push(p[0] + nr[0] * l, p[1] + nr[1] * l, p[2] + nr[2] * l); };
  const vc = val((A[0] + B[0] + C[0]) / 3, (A[1] + B[1] + C[1]) / 3, (A[2] + B[2] + C[2]) / 3);
  if (Math.abs(vc) >= 1.5 * L) {
    if (vc < 0) for (const [p, nr] of [[A, NA], [B, NB], [C, NC]]) { push(fill.pos, p, nr, lift); fill.nrm.push(...nr); }
    return;
  }
  const n = Math.max(1, Math.min(32, Math.ceil(L / h)));
  // grid points (i, j) with i + j <= n: A + (B - A) i / n + (C - A) j / n
  const id = (i, j) => (j * (2 * n + 3 - j)) / 2 + i;
  const np = ((n + 1) * (n + 2)) / 2, gp = new Float64Array(np * 3), gn = new Float64Array(np * 3), gv = new Float64Array(np);
  for (let j = 0; j <= n; j++) for (let i = 0; i + j <= n; i++) {
    const u = i / n, w = j / n, k = id(i, j);
    for (let q = 0; q < 3; q++) { gp[k * 3 + q] = A[q] + (B[q] - A[q]) * u + (C[q] - A[q]) * w; gn[k * 3 + q] = NA[q] * (1 - u - w) + NB[q] * u + NC[q] * w; }
    const ln = Math.hypot(gn[k * 3], gn[k * 3 + 1], gn[k * 3 + 2]) || 1; gn[k * 3] /= ln; gn[k * 3 + 1] /= ln; gn[k * 3 + 2] /= ln;
    gv[k] = val(gp[k * 3], gp[k * 3 + 1], gp[k * 3 + 2]);
  }
  const pt = (k) => [gp[k * 3], gp[k * 3 + 1], gp[k * 3 + 2]], nm = (k) => [gn[k * 3], gn[k * 3 + 1], gn[k * 3 + 2]];
  const cut = (a, b) => { const t = gv[a] / (gv[a] - gv[b]), p = pt(a), q = pt(b), m = nm(a), o = nm(b); return [[p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t], [m[0] + (o[0] - m[0]) * t, m[1] + (o[1] - m[1]) * t, m[2] + (o[2] - m[2]) * t]]; };
  const tri = (a, b, c) => {
    const ins = [gv[a] < 0, gv[b] < 0, gv[c] < 0], k = ins[0] + ins[1] + ins[2];
    if (!k) return;
    const vs = [a, b, c];
    if (k === 3) { for (const v of vs) { push(fill.pos, pt(v), nm(v), lift); fill.nrm.push(...nm(v)); } return; }
    // rotate so that the odd corner comes first
    let r0 = 0; for (let q = 0; q < 3; q++) if (ins[q] === (k === 1)) r0 = q;
    const o = vs[r0], p1 = vs[(r0 + 1) % 3], p2 = vs[(r0 + 2) % 3], e1 = cut(o, p1), e2 = cut(o, p2);
    const poly = k === 1 ? [[pt(o), nm(o)], e1, e2] : [e2, e1, [pt(p1), nm(p1)], [pt(p2), nm(p2)]];
    for (let q = 1; q + 1 < poly.length; q++) for (const [p, nr] of [poly[0], poly[q], poly[q + 1]]) { push(fill.pos, p, nr, lift); fill.nrm.push(...nr); }
    push(line, e1[0], e1[1], liftLine); push(line, e2[0], e2[1], liftLine);
  };
  for (let j = 0; j < n; j++) for (let i = 0; i + j < n; i++) {
    tri(id(i, j), id(i + 1, j), id(i, j + 1));
    if (i + j + 1 < n) tri(id(i + 1, j), id(i + 1, j + 1), id(i, j + 1));
  }
}
function dist2(a, b) { return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2; }
// Split the triangles of a zone so that the edges of brush strokes become real mesh edges: near an edge the
// triangles are bisected (longest edge first) down to about h, then every mesh edge the stroke edge crosses is
// split exactly at the crossing. Only the zone is refined; a triangle outside it that shares a split edge is
// split along with it, so the mesh stays closed. The shape does not change (new points lie on old edges).
// strokes: [{ f: strokeField, mask: Uint8Array per triangle of T or null }]. Returns the new vertices, the
// triangles of the zone and of its neighbours (or of the whole mesh with o.full), each with its parent triangle.
export function splitAlongStrokes(T, zone, strokes, o = {}) {
  const nV0 = T.pos.length / 3, P0 = T.pos, h = Math.max(o.h || T.refLen || 1, 1e-6), maxTris = o.maxTris || 4e6, vn0 = o.normals || null;
  const NP = [], NN = [];
  const px = (v) => (v < nV0 ? P0[v * 3] : NP[(v - nV0) * 3]), py = (v) => (v < nV0 ? P0[v * 3 + 1] : NP[(v - nV0) * 3 + 1]), pz = (v) => (v < nV0 ? P0[v * 3 + 2] : NP[(v - nV0) * 3 + 2]);
  const nrm = (v, k) => (v < nV0 ? vn0[v * 3 + k] : NN[(v - nV0) * 3 + k]);
  const len2 = (a, b) => (px(a) - px(b)) ** 2 + (py(a) - py(b)) ** 2 + (pz(a) - pz(b)) ** 2;
  const lt = [], par = [], inz = [], alive = [], edges = new Map();
  const ek = (a, b) => (a < b ? a * 67108864 + b : b * 67108864 + a);
  const link = (id, a, b) => { const k = ek(a, b); const l = edges.get(k); if (l) l.push(id); else edges.set(k, [id]); };
  const unlink = (id, a, b) => { const k = ek(a, b), l = edges.get(k); if (!l) return; const i = l.indexOf(id); if (i >= 0) l.splice(i, 1); if (!l.length) edges.delete(k); };
  const add = (a, b, c, p, z) => { const id = alive.length; lt.push(a, b, c); par.push(p); inz.push(z); alive.push(1); link(id, a, b); link(id, b, c); link(id, c, a); return id; };
  const kill = (id) => { alive[id] = 0; const a = lt[id * 3], b = lt[id * 3 + 1], c = lt[id * 3 + 2]; unlink(id, a, b); unlink(id, b, c); unlink(id, c, a); };
  // Only triangles a stroke edge passes near are refined; triangles well inside or outside a stroke stay whole.
  // They and every triangle sharing an edge with them are edited, the rest of the zone is passed on as it is.
  const near = new Uint8Array(T.nT), zl = [], nl = [];
  for (let f = 0; f < T.nT; f++) if (zone[f]) zl.push(f);
  for (const f of zl) {
    const a = T.tri[f * 3], b = T.tri[f * 3 + 1], c = T.tri[f * 3 + 2];
    const L = Math.sqrt(Math.max(len2(a, b), len2(b, c), len2(c, a))), x = T.cen[f * 3], y = T.cen[f * 3 + 1], z = T.cen[f * 3 + 2];
    for (const s of strokes) { if (s.mask && !s.mask[f]) continue; const d = s.f(x, y, z); if (d !== null && Math.abs(d) < 1.5 * L) { near[f] = 1; nl.push(f); break; } }
  }
  const mine = new Int32Array(T.nT).fill(-1);
  for (const f of nl) for (const g of [f, T.nbr[f * 3], T.nbr[f * 3 + 1], T.nbr[f * 3 + 2]]) if (g >= 0 && mine[g] < 0) mine[g] = add(T.tri[g * 3], T.tri[g * 3 + 1], T.tri[g * 3 + 2], g, near[g]);
  const newVert = (a, b, t) => {
    const v = nV0 + NP.length / 3;
    NP.push(px(a) + (px(b) - px(a)) * t, py(a) + (py(b) - py(a)) * t, pz(a) + (pz(b) - pz(a)) * t);
    if (vn0) { const n = [0, 1, 2].map((k) => nrm(a, k) * (1 - t) + nrm(b, k) * t), l = Math.hypot(...n) || 1; NN.push(n[0] / l, n[1] / l, n[2] / l); }
    return v;
  };
  // Split edge a-b at vertex m in every triangle that has it; returns the new triangles
  const splitEdge = (a, b, m) => {
    const l = edges.get(ek(a, b)); if (!l) return [];
    const out = [];
    for (const id of l.slice()) {
      const t = [lt[id * 3], lt[id * 3 + 1], lt[id * 3 + 2]], p = par[id], z = inz[id];
      kill(id);
      out.push(add(...t.map((v) => (v === b ? m : v)), p, z), add(...t.map((v) => (v === a ? m : v)), p, z));
    }
    return out;
  };
  const counts = (id, s) => !s.mask || s.mask[par[id]];
  const longest = (id) => {
    const a = lt[id * 3], b = lt[id * 3 + 1], c = lt[id * 3 + 2], e0 = len2(a, b), e1 = len2(b, c), e2 = len2(c, a);
    return e0 >= e1 && e0 >= e2 ? [a, b] : e1 >= e2 ? [b, c] : [c, a];
  };
  // 1. bisect triangles the stroke edge passes near, until they are about h small
  const queue = []; for (let id = 0; id < alive.length; id++) if (inz[id]) queue.push(id);
  while (queue.length && alive.length < maxTris) {
    const id = queue.pop(); if (!alive[id]) continue;
    const a = lt[id * 3], b = lt[id * 3 + 1], c = lt[id * 3 + 2];
    const e0 = len2(a, b), e1 = len2(b, c), e2 = len2(c, a), L2 = Math.max(e0, e1, e2);
    if (L2 <= h * h) continue;
    const L = Math.sqrt(L2), cx = (px(a) + px(b) + px(c)) / 3, cy = (py(a) + py(b) + py(c)) / 3, cz = (pz(a) + pz(b) + pz(c)) / 3;
    let near = false;
    for (const s of strokes) { if (!counts(id, s)) continue; const d = s.f(cx, cy, cz); if (d !== null && Math.abs(d) < L) { near = true; break; } }
    if (!near) continue;
    // Longest-edge bisection along the path of longest edges: a neighbour whose own longest edge is another one
    // is split there first, so no thin slivers come up (the neighbour outside the zone is split as it is)
    for (let guard = 0; alive[id] && guard < 64; guard++) {
      let cur = id;
      for (let step = 0; step < 64; step++) {
        const [u, w] = longest(cur), l = edges.get(ek(u, w)), nb = l ? l.find((x) => x !== cur) : undefined;
        if (nb === undefined || !inz[nb] || len2(...longest(nb)) <= len2(u, w) * (1 + 1e-9)) {
          for (const nid of splitEdge(u, w, newVert(u, w, 0.5))) if (inz[nid]) queue.push(nid);
          break;
        }
        cur = nb;
      }
      if (cur === id) break;
    }
    if (alive[id]) queue.push(id);
  }
  // 2. split every edge the stroke edge crosses exactly at the crossing (close to a corner the corner counts)
  for (const s of strokes) {
    const dv = new Map(), dOf = (v) => { let d = dv.get(v); if (d === undefined) { d = s.f(px(v), py(v), pz(v)); dv.set(v, d); } return d; };
    const todo = [], seen = new Set();
    for (let id = 0; id < alive.length; id++) {
      if (!alive[id] || !inz[id] || !counts(id, s)) continue;
      for (let k = 0; k < 3; k++) {
        const a = lt[id * 3 + k], b = lt[id * 3 + (k + 1) % 3], key = ek(a, b);
        if (seen.has(key)) continue; seen.add(key);
        const da = dOf(a), db = dOf(b);
        if (da === null || db === null || (da < 0) === (db < 0)) continue;
        todo.push(a, b, da, db);
      }
    }
    for (let i = 0; i < todo.length; i += 4) {
      const a = todo[i], b = todo[i + 1]; let lo = 0, hi = 1, dlo = todo[i + 2];
      for (let it = 0; it < 24; it++) {
        const t = (lo + hi) / 2, d = s.f(px(a) + (px(b) - px(a)) * t, py(a) + (py(b) - py(a)) * t, pz(a) + (pz(b) - pz(a)) * t);
        if (d === null || (d < 0) === (dlo < 0)) lo = t; else hi = t;
      }
      const t = (lo + hi) / 2;
      if (t > 0.1 && t < 0.9 && alive.length < maxTris) { const m = newVert(a, b, t); dv.set(m, 0); splitEdge(a, b, m); }
    }
  }
  // collect
  let n = 0; for (let id = 0; id < alive.length; id++) n += alive[id];
  const pass = o.full ? null : zl.filter((f) => mine[f] < 0);
  let rest = 0; if (pass) rest = pass.length; else for (let f = 0; f < T.nT; f++) if (mine[f] < 0) rest++;
  const tri = new Uint32Array((n + rest) * 3), parent = new Int32Array(n + rest), inZone = new Uint8Array(n + rest);
  let j = 0;
  const keep = (f) => { tri[j * 3] = T.tri[f * 3]; tri[j * 3 + 1] = T.tri[f * 3 + 1]; tri[j * 3 + 2] = T.tri[f * 3 + 2]; parent[j] = f; inZone[j++] = zone[f]; };
  if (pass) for (const f of pass) keep(f); else for (let f = 0; f < T.nT; f++) if (mine[f] < 0) keep(f);
  for (let id = 0; id < alive.length; id++) if (alive[id]) { tri[j * 3] = lt[id * 3]; tri[j * 3 + 1] = lt[id * 3 + 1]; tri[j * 3 + 2] = lt[id * 3 + 2]; parent[j] = par[id]; inZone[j++] = zone[par[id]]; }
  return { nV0, newPos: Float64Array.from(NP), newNrm: vn0 ? Float32Array.from(NN) : null, tri, parent, inZone, px, py, pz };
}
// The triangles of the lists plus every triangle that shares a corner with one of them (a brush stroke passing
// close to a corner also reaches the triangles that only touch the corner)
export function faceRing(T, lists) {
  const nV = T.pos.length / 3, vm = new Uint8Array(nV), out = new Uint8Array(T.nT);
  for (const l of lists) for (const f of l) if (f < T.nT) { vm[T.tri[f * 3]] = 1; vm[T.tri[f * 3 + 1]] = 1; vm[T.tri[f * 3 + 2]] = 1; }
  for (let f = 0; f < T.nT; f++) if (vm[T.tri[f * 3]] || vm[T.tri[f * 3 + 1]] || vm[T.tri[f * 3 + 2]]) out[f] = 1;
  return out;
}
// Label of the triangles from splitAlongStrokes: the base label of the parent, then the strokes in their order
// (painting adds, erasing removes) wherever a stroke counts for that triangle
export function strokeLabels(sp, base, strokes) {
  const n = sp.parent.length, lab = new Uint8Array(n), { tri, px, py, pz } = sp;
  for (let i = 0; i < n; i++) {
    const p = sp.parent[i]; let l = base[p] ? 1 : 0;
    if (sp.inZone[i]) {
      const a = tri[i * 3], b = tri[i * 3 + 1], c = tri[i * 3 + 2], x = (px(a) + px(b) + px(c)) / 3, y = (py(a) + py(b) + py(c)) / 3, z = (pz(a) + pz(b) + pz(c)) / 3;
      for (const s of strokes) { if (s.mask && !s.mask[p]) continue; const d = s.f(x, y, z); if (d !== null && d < 0) l = s.sub ? 0 : 1; }
    }
    lab[i] = l;
  }
  return lab;
}
// Lay the line vertices along the edge of the brush strokes: the brush selects whole triangles of the working
// mesh, so its edge runs in steps along them. Every line vertex near a stroke edge moves within its tangent plane
// onto the round edge (as far as no triangle around it folds). Returns the set of moved vertices.
function snapToBrush(T0, T, vn, loops, brushes, skip = null) {
  const tol = 2.5 * (T0.refLen || 0.5), bd = brushDistance(brushes, tol);
  if (!bd) return null;
  // Only where a stroke painted (its triangles plus one ring): the distance is measured straight through space
  // and would otherwise also reach neighbouring surfaces the brush never touched
  let foot = null;
  if (brushes.every((b) => b.faces)) {
    foot = new Uint8Array(T0.pos.length / 3);
    const mark = (f) => { for (let k = 0; k < 3; k++) foot[T0.tri[f * 3 + k]] = 1; };
    for (const b of brushes) for (const f of b.faces) { if (f >= T0.nT) continue; mark(f); for (let k = 0; k < 3; k++) { const g = T0.nbr[f * 3 + k]; if (g >= 0) mark(g); } }
  }
  const { put, moved } = lineMover(T0, T, loops);
  const target = (v, p) => {
    const m = [vn[v * 3], vn[v * 3 + 1], vn[v * 3 + 2]];
    let q = p, phi0 = null;
    for (let it = 0; it < 4; it++) {
      const phi = bd(q[0], q[1], q[2]); if (phi === null) return null;
      if (it === 0) { if (Math.abs(phi) > tol) return null; phi0 = phi; }
      if (Math.abs(phi) < 1e-4 * tol) break;
      const g = bd.grad, gm = dot(g, m), t = [g[0] - m[0] * gm, g[1] - m[1] * gm, g[2] - m[2] * gm], tl2 = dot(t, t);
      if (tl2 < 0.04) return null; // the edge runs across the surface here, not along it
      q = sub(q, mul(t, phi / tl2));
    }
    return len(sub(q, p)) <= 1.5 * tol && phi0 !== null ? q : null;
  };
  let rest = [];
  for (const loop of loops) {
    const n = loop.length;
    for (let i = 0; i < n; i++) {
      const v = loop[i];
      if ((skip && skip.has(v)) || (foot && !foot[v])) continue;
      const p = [T.pos[v * 3], T.pos[v * 3 + 1], T.pos[v * 3 + 2]];
      const q = target(v, p); if (!q) continue;
      // The line must run along the stroke edge here: where it meets the edge at an angle (a magic wand border
      // running into the stroke), it stays as it is
      const a = loop[(i + n - 1) % n], b = loop[(i + 1) % n];
      const tg = [T0.pos[b * 3] - T0.pos[a * 3], T0.pos[b * 3 + 1] - T0.pos[a * 3 + 1], T0.pos[b * 3 + 2] - T0.pos[a * 3 + 2]], tl = len(tg);
      bd(p[0], p[1], p[2]);
      if (tl > 0 && Math.abs(dot(tg, bd.grad)) > 0.5 * tl) continue;
      if (put(v, q) < 1) rest.push(v);
    }
  }
  // Vertices that could not go all the way: try again once their neighbours have moved
  for (let pass = 0; pass < 3 && rest.length; pass++) {
    rest = rest.filter((v) => { const q = target(v, [T.pos[v * 3], T.pos[v * 3 + 1], T.pos[v * 3 + 2]]); return q && put(v, q) < 1; });
  }
  return moved;
}
function orientCaps(T, lab, caps) {
  // Check direction: cap.normal should point into the selected part (the pin goes the other way into the other
  // part). The line runs along the boundary edges of the selected faces, so its Newell vector equals the vector
  // area of any surface spanned by it, oriented towards the selected part; its sign is exact. Only when that
  // vector is short compared with the size of the line (strongly wavy line, no clear plane) is the direction
  // decided from where the faces lie. A sunken selection (an eye in its socket) would mislead that test, as the
  // surrounding faces lie in front of it.
  for (const cap of caps) {
    const P = cap.loop.map((v) => [T.pos[v * 3], T.pos[v * 3 + 1], T.pos[v * 3 + 2]]);
    let nw = [0, 0, 0];
    for (let i = 0; i < P.length; i++) { const a = P[i], b = P[(i + 1) % P.length]; nw = add(nw, cross(a, b)); }
    const vecArea = len(nw) / 2, rMax = Math.max(...cap.poly2.map((q) => Math.hypot(q[0], q[1])));
    const clear = vecArea > 0.15 * Math.PI * rMax * rMax;
    let sA = [0, 0, 0], wA = 0, sB = [0, 0, 0], wB = 0;
    const R2 = Math.pow(Math.max(...cap.poly2.map((q) => Math.hypot(q[0], q[1]))) * 1.5, 2);
    for (let f = 0; f < T.nT; f++) {
      const c = [T.cen[f * 3], T.cen[f * 3 + 1], T.cen[f * 3 + 2]];
      const d = sub(c, cap.center); if (dot(d, d) > R2) continue;
      if (lab[f]) { sA = add(sA, mul(d, T.area[f])); wA += T.area[f]; } else { sB = add(sB, mul(d, T.area[f])); wB += T.area[f]; }
    }
    if (wA && wB) {
      const dir = sub(mul(sA, 1 / wA), mul(sB, 1 / wB));
      cap.massDir = norm(mul(dir, -1)); // from A to B, towards the material of the other part
      if (clear) { if (dot(cap.massDir, cap.normal) > 0) cap.massDir = mul(cap.massDir, -1); continue; }
      if (dot(dir, cap.normal) < 0) cap.normal = mul(cap.normal, -1);
      if (cap.newell && dot(cap.newell, cap.normal) < 0) cap.newell = mul(cap.newell, -1);
      if (cap.pf) cap.pf.normal = cap.newell;
    }
  }
}

// ---------- Flush cut on a support surface ----------
// A detail standing on a surface (a shoe on a base, a button on a jacket) is separated along the crease that the
// selection found. That crease often lies a little above the surface (shoe upper / sole), so a flat remnant of the
// detail stays on the surface, and the cut face spans the uneven line. Instead: measure the surface around the
// line (quadric fitted to the faces of the other side), continue it smoothly under the detail and split exactly
// there. The surface keeps its shape, the detail gets everything above it, and the edge is the clean intersection
// curve of the model with the smooth surface instead of a path along triangle edges.
const qf = (c, x, y) => c[0] + c[1] * x + c[2] * y + c[3] * x * x + c[4] * x * y + c[5] * y * y;
function frameOf(w) { const ref = Math.abs(w[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]; const u = norm(cross(ref, w)), v = cross(w, u); return { u, v, w }; }
function solveSym(A, b) {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let i = 0; i < n; i++) {
    let p = i; for (let k = i + 1; k < n; k++) if (Math.abs(M[k][i]) > Math.abs(M[p][i])) p = k;
    [M[i], M[p]] = [M[p], M[i]]; if (Math.abs(M[i][i]) < 1e-14) return null;
    for (let k = i + 1; k < n; k++) { const f = M[k][i] / M[i][i]; for (let j = i; j <= n; j++) M[k][j] -= f * M[i][j]; }
  }
  const x = new Array(n).fill(0);
  for (let i = n - 1; i >= 0; i--) { let s = M[i][n]; for (let j = i + 1; j < n; j++) s -= M[i][j] * x[j]; x[i] = s / M[i][i]; }
  return x;
}
// Faces of one side (lab === side) within surface distance R of the line, with their distance
function ringFaces(T, lab, side, loop, R) {
  const onLoop = new Uint8Array(T.pos.length / 3), dist = new Map(), h = new Heap();
  for (const v of loop) onLoop[v] = 1;
  for (let f = 0; f < T.nT; f++) {
    if (lab[f] !== side) continue;
    if (onLoop[T.tri[f * 3]] || onLoop[T.tri[f * 3 + 1]] || onLoop[T.tri[f * 3 + 2]]) { dist.set(f, 0); h.push(0, f); }
  }
  while (h.size) {
    const [d, f] = h.pop(); if (d > dist.get(f)) continue;
    for (let k = 0; k < 3; k++) {
      const g = T.nbr[f * 3 + k]; if (g < 0 || lab[g] !== side) continue;
      const nd = d + Math.hypot(T.cen[g * 3] - T.cen[f * 3], T.cen[g * 3 + 1] - T.cen[f * 3 + 1], T.cen[g * 3 + 2] - T.cen[f * 3 + 2]);
      if (nd > R) continue; const od = dist.get(g); if (od === undefined || nd < od) { dist.set(g, nd); h.push(nd, g); }
    }
  }
  return dist;
}
const pip2 = (poly, x, y) => { let inside = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1]; if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside; } return inside; };
// Try the faces of `side` as the support surface for the other side. Returns the surface or null (with the
// reason in info.why).
function fitSupport(T, P, lab, loop, side, info) {
  const n = P.length, c = mul(P.reduce((s, p) => add(s, p), [0, 0, 0]), 1 / n);
  let D = 0; for (const p of P) D = Math.max(D, len(sub(p, c)));
  const R = Math.min(15, Math.max(3, 0.6 * D));
  const dist = ringFaces(T, lab, side, loop, R);
  let inl = []; for (const [f, d] of dist) if (d > 0.15 * R) inl.push(f);
  if (inl.length < 30) { info.why = 'ring'; return null; }
  let nm = [0, 0, 0]; for (const f of inl) nm = add(nm, mul([T.nrm[f * 3], T.nrm[f * 3 + 1], T.nrm[f * 3 + 2]], T.area[f]));
  if (len(nm) < 1e-9) { info.why = 'normal'; return null; }
  nm = norm(nm);
  let coef = null, fr = null, rms = 0;
  const local = (f) => { const d = sub([T.cen[f * 3], T.cen[f * 3 + 1], T.cen[f * 3 + 2]], c); return [dot(d, fr.u), dot(d, fr.v), dot(d, fr.w)]; };
  for (let it = 0; it < 4; it++) {
    fr = frameOf(nm);
    // faces facing the same way as the surface (a crease wall or the side of the detail is left out)
    inl = inl.filter((f) => dot([T.nrm[f * 3], T.nrm[f * 3 + 1], T.nrm[f * 3 + 2]], nm) > 0.82);
    if (inl.length < 30) { info.why = 'inliers'; return null; }
    const A = Array.from({ length: 6 }, () => new Array(6).fill(0)), b = new Array(6).fill(0);
    for (const f of inl) {
      const [x, y, z] = local(f), w = T.area[f], r = [1, x, y, x * x, x * y, y * y];
      for (let i = 0; i < 6; i++) { b[i] += w * r[i] * z; for (let j = 0; j < 6; j++) A[i][j] += w * r[i] * r[j]; }
    }
    for (let i = 3; i < 6; i++) A[i][i] += 1e-6 * (A[0][0] || 1);
    coef = solveSym(A, b); if (!coef) { info.why = 'solve'; return null; }
    const res = inl.map((f) => { const [x, y, z] = local(f); return Math.abs(z - qf(coef, x, y)); });
    const med = res.slice().sort((a, b2) => a - b2)[res.length >> 1];
    rms = Math.sqrt(res.reduce((s, r) => s + r * r, 0) / res.length);
    nm = norm(add(fr.w, add(mul(fr.u, -coef[1]), mul(fr.v, -coef[2]))));
    inl = inl.filter((f, i) => res[i] < Math.max(4 * med, 0.02));
  }
  // The faces of a ring around the line pin a quadric down poorly: its curvature terms are mostly noise there and
  // grow into millimetres when the surface is continued under the detail. If a plane explains the ring about as
  // well, the support is flat (a base, a table top).
  {
    const A3 = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], b3 = [0, 0, 0];
    for (const f of inl) { const [x, y, z] = local(f), w = T.area[f], r = [1, x, y]; for (let i = 0; i < 3; i++) { b3[i] += w * r[i] * z; for (let j = 0; j < 3; j++) A3[i][j] += w * r[i] * r[j]; } }
    const pl = solveSym(A3, b3);
    if (pl) {
      const rp = inl.map((f) => { const [x, y, z] = local(f); return z - (pl[0] + pl[1] * x + pl[2] * y); });
      const rmsP = Math.sqrt(rp.reduce((a, r) => a + r * r, 0) / rp.length);
      if (rmsP <= Math.max(1.6 * rms, 0.025)) { coef = [pl[0], pl[1], pl[2], 0, 0, 0]; rms = rmsP; }
    }
  }
  const p2raw = P.map((p) => { const d = sub(p, c); return [dot(d, fr.u), dot(d, fr.v)]; });
  // A line that folds over itself seen along the normal (a hook where it leaves the surface) is replaced by its
  // outer rim, like the straight cut does, instead of giving up on the support surface
  const p2 = isSimple(p2raw) ? p2raw : outerRim(p2raw);
  if (!p2) { info.why = 'outline'; return null; }
  // The support must surround the line (seen along its normal) and lie outside it: a small selected patch is no
  // support for the rest of the model
  const bins = new Uint8Array(24); let aIn = 0, aAll = 0;
  for (const f of inl) {
    const [x, y] = local(f); bins[Math.floor(((Math.atan2(y, x) + Math.PI) / (2 * Math.PI)) * 24) % 24] = 1;
    aAll += T.area[f]; if (pip2(p2, x, y)) aIn += T.area[f];
  }
  const cover = bins.reduce((s, x) => s + x, 0);
  const hl = P.map((p, i) => dot(sub(p, c), fr.w) - qf(coef, p2raw[i][0], p2raw[i][1]));
  const hs = hl.slice().sort((a, b2) => a - b2), hMed = hs[n >> 1];
  Object.assign(info, { rms, cover, inside: aIn / (aAll || 1), hMin: hs[0], hMed, hMax: hs[n - 1], D });
  if (!isSimple(p2)) { info.why = 'outline'; return null; }
  if (cover < 22) { info.why = 'cover'; return null; }
  if (aIn > 0.2 * aAll) { info.why = 'inside'; return null; }
  if (rms > Math.max(0.05, 0.004 * D)) { info.why = 'rough'; return null; }
  if (hMed < -0.05 || hs[Math.floor(n * 0.05)] < -Math.max(0.3, 0.02 * D)) { info.why = 'below'; return null; }
  if (hs[n - 1] > Math.max(3, D)) { info.why = 'high'; return null; }
  const eps = Math.max(0.03, 2.5 * rms), margin = Math.min(4, Math.max(1.5, 0.12 * D));
  coef = flattenQuadric(coef, p2, D);
  // grip: how far beyond the line support material may move to the detail. Only the smoothing of the line
  // (about one edge length) needs room here; with the full margin, a strip of the surrounding surface up to the
  // next crease or a neighbouring cut face would be cut out along with the detail.
  let seg = 0; for (let i = 0; i < n; i++) seg += len(sub(P[(i + 1) % n], P[i]));
  const grip = Math.min(margin, Math.max(2 * eps, (1.5 * seg) / n));
  return { u: fr.u, v: fr.v, w: fr.w, origin: c, coef, rms, D, eps, margin, grip, hMin: hs[0], hMax: hs[n - 1], p2, supportIsB: side === 0 };
}
// A support surface that is flat within the noise of a real model (a base, a table top) becomes an exact plane:
// the cap is then one planar face, shaded evenly, instead of a faceted surface with sub-0.1 mm steps that show
// as streaks. The quadric stays where the surface is really curved. Least-squares plane over the footprint.
function flattenQuadric(coef, p2, D) {
  if (Math.abs(coef[3]) + Math.abs(coef[4]) + Math.abs(coef[5]) === 0) return coef;
  const xs = p2.map((q) => q[0]), ys = p2.map((q) => q[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys), N = 14, pts = [];
  for (let i = 0; i <= N; i++) for (let j = 0; j <= N; j++) { const x = x0 + ((x1 - x0) * i) / N, y = y0 + ((y1 - y0) * j) / N; if (pip2(p2, x, y)) pts.push([x, y, qf(coef, x, y)]); }
  for (const q of p2) pts.push([q[0], q[1], qf(coef, q[0], q[1])]);
  const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], b = [0, 0, 0];
  for (const [x, y, z] of pts) { const r = [1, x, y]; for (let i = 0; i < 3; i++) { b[i] += r[i] * z; for (let j = 0; j < 3; j++) A[i][j] += r[i] * r[j]; } }
  const pl = solveSym(A, b); if (!pl) return coef;
  let dev = 0; for (const [x, y, z] of pts) dev = Math.max(dev, Math.abs(z - (pl[0] + pl[1] * x + pl[2] * y)));
  return dev <= Math.min(0.15, Math.max(0.03, 0.0015 * D)) ? [pl[0], pl[1], pl[2], 0, 0, 0] : coef;
}
// Support surface for a separation line (either side may be the support), or null
export function findSupport(T, P, lab, loop, info = {}) {
  for (const side of [0, 1]) { const i2 = {}; const s = fitSupport(T, P, lab, loop, side, i2); info[side ? 'sel' : 'rest'] = i2; if (s) return s; }
  return null;
}
// World position on the support surface (raised by eps) above/below a point
export function onSupport(S, p) {
  const d = sub(p, S.origin), x = dot(d, S.u), y = dot(d, S.v);
  return add(S.origin, add(add(mul(S.u, x), mul(S.v, y)), mul(S.w, qf(S.coef, x, y) + S.eps)));
}
// Solids in the column over the footprint: L = below the support surface (line grown by margin), U = above it
// (line grown only by grip, so nothing of the surrounding surface beyond the line changes sides)
function supportSolids(S) {
  const { u, v, w, origin: c, coef, eps, margin } = S;
  const cs = W.CrossSection.ofPolygons([S.p2], 'NonZero'), fp = cs.offset(margin, 'Round', 2, 24), fpIn = cs.offset(S.grip ?? margin, 'Round', 2, 24); cs.delete();
  const bb = fp.bounds();
  // Grid fine enough that the flat triangles stay within a third of eps of the curved surface
  const curv = Math.max(2 * Math.abs(coef[3]), Math.abs(coef[4]), 2 * Math.abs(coef[5]), 1e-9);
  const span = Math.max(bb.max[0] - bb.min[0], bb.max[1] - bb.min[1]);
  const step = Math.min(2, Math.max(0.2, span / 160, Math.sqrt((8 * eps) / 3 / curv)));
  const nx = Math.max(2, Math.ceil((bb.max[0] - bb.min[0]) / step) + 1), ny = Math.max(2, Math.ceil((bb.max[1] - bb.min[1]) / step) + 1);
  const xs = (i) => bb.min[0] + ((bb.max[0] - bb.min[0]) * i) / (nx - 1), ys = (j) => bb.min[1] + ((bb.max[1] - bb.min[1]) * j) / (ny - 1);
  let zLo = Infinity, zHi = -Infinity;
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) { const z = qf(coef, xs(i), ys(j)); zLo = Math.min(zLo, z); zHi = Math.max(zHi, z); }
  const zBot = zLo + Math.min(0, S.hMin) - margin - 1, zTop = zHi + Math.max(0, S.hMax) + margin;
  // Height field box: top grid on the surface, walls down to a flat bottom (fan around a centre point)
  const ring = [];
  for (let i = 0; i < nx - 1; i++) ring.push([i, 0]);
  for (let j = 0; j < ny - 1; j++) ring.push([nx - 1, j]);
  for (let i = nx - 1; i > 0; i--) ring.push([i, ny - 1]);
  for (let j = ny - 1; j > 0; j--) ring.push([0, j]);
  const nTop = nx * ny, nR = ring.length, pos = new Float32Array((nTop + nR + 1) * 3), tri = [];
  const top = (i, j) => i * ny + j;
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) { const k = top(i, j) * 3; pos[k] = xs(i); pos[k + 1] = ys(j); pos[k + 2] = qf(coef, xs(i), ys(j)) + eps; }
  ring.forEach(([i, j], r) => { const k = (nTop + r) * 3; pos[k] = xs(i); pos[k + 1] = ys(j); pos[k + 2] = zBot; });
  const mid = nTop + nR; pos[mid * 3] = (bb.min[0] + bb.max[0]) / 2; pos[mid * 3 + 1] = (bb.min[1] + bb.max[1]) / 2; pos[mid * 3 + 2] = zBot;
  for (let i = 0; i + 1 < nx; i++) for (let j = 0; j + 1 < ny; j++) tri.push(top(i, j), top(i + 1, j), top(i + 1, j + 1), top(i, j), top(i + 1, j + 1), top(i, j + 1));
  // the ring runs counter-clockwise seen from above: walls face outwards, the bottom fan faces down
  for (let r = 0; r < nR; r++) {
    const [i0, j0] = ring[r], [i1, j1] = ring[(r + 1) % nR], a = top(i0, j0), b = top(i1, j1), a2 = nTop + r, b2 = nTop + (r + 1) % nR;
    tri.push(a, a2, b2, a, b2, b, mid, b2, a2);
  }
  const hf = new W.Manifold(new W.Mesh({ numProp: 3, vertProperties: pos, triVerts: Uint32Array.from(tri) }));
  const e0 = fp.extrude(zTop - zBot), col = e0.translate([0, 0, zBot]); e0.delete(); fp.delete();
  const e1 = fpIn.extrude(zTop - zBot), colIn = e1.translate([0, 0, zBot]); e1.delete(); fpIn.delete();
  const L0 = hf.intersect(col), U0 = colIn.subtract(hf); hf.delete(); col.delete(); colIn.delete();
  const M = [u[0], u[1], u[2], 0, v[0], v[1], v[2], 0, w[0], w[1], w[2], 0, c[0], c[1], c[2], 1];
  const L = L0.transform(M), U = U0.transform(M); L0.delete(); U0.delete();
  const c2 = W.CrossSection.ofPolygons([S.p2], 'NonZero'), area = Math.abs(c2.area()); c2.delete();
  return { L, U, area };
}
// Split A and B along the support surface. Only material that touches the old cut face changes sides (a piece
// of something else that happens to reach into the column stays where it was). Returns null if nothing sensible
// came out; A and B are then unchanged.
function flushSplit(A, B, S, capPts) {
  const key = (x, y, z) => `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}`;
  const capKeys = new Set(capPts.map((p) => key(p[0], p[1], p[2])));
  const touches = (m) => { const g = m.getMesh(), vp = g.vertProperties, np = g.numProp; for (let i = 0; i < vp.length; i += np) if (capKeys.has(key(vp[i], vp[i + 1], vp[i + 2]))) return true; return false; };
  const { L, U, area } = supportSolids(S);
  const det = S.supportIsB ? A : B, sup = S.supportIsB ? B : A;
  const up = sup.intersect(U), down = det.intersect(L); // candidates: support above the surface, detail below it
  // Height of the points of a piece over the support surface (min, max)
  const span = (m) => { const g = m.getMesh(), vp = g.vertProperties, np = g.numProp; let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < vp.length; i += np) { const d = [vp[i] - S.origin[0], vp[i + 1] - S.origin[1], vp[i + 2] - S.origin[2]], x = dot(d, S.u), y = dot(d, S.v), h = dot(d, S.w) - qf(S.coef, x, y); lo = Math.min(lo, h); hi = Math.max(hi, h); }
    return [lo, hi]; };
  // Only a thin layer between the surface and the line changes sides: a piece that reaches further (a strand of
  // hair continuing under a small line, cut into a square post by the column) stays where it was
  const slack = Math.max(0.2, 2 * S.eps, 0.1 * Math.max(0, S.hMax));
  const inLayer = (m, isUp) => { const [lo, hi] = span(m); return isUp ? hi <= Math.max(0, S.hMax) + slack : lo >= Math.min(0, S.hMin) - slack; };
  const sortOut = (M, isUp) => { const keep = [], back = []; for (const p of M.decompose()) { if (p.volume() < 1e-4) { p.delete(); continue; } (touches(p) && inLayer(p, isUp) ? keep : back).push(p); } M.delete(); return { keep, back }; };
  const U1 = sortOut(up, true), D1 = sortOut(down, false);
  const vMove = [...U1.keep, ...D1.keep].reduce((s, p) => s + p.volume(), 0);
  // Guard: what changes sides is a thin layer over the footprint, not a whole part
  const limit = area * (Math.max(0, S.hMax) + S.eps) * 2 + S.D * S.margin * 2;
  let res = null;
  if (vMove > 1e-3 && vMove <= limit) {
    // Each boolean copies the whole part: skip the ones with nothing to move
    const uK = U1.keep.length ? W.Manifold.union(U1.keep) : null, dK = D1.keep.length ? W.Manifold.union(D1.keep) : null;
    let det2 = det, sup2 = sup;
    if (dK) { const a1 = det2.subtract(dK), b1 = sup2.add(dK); det2 = a1; sup2 = b1; dK.delete(); }
    if (uK) { const a1 = det2.add(uK), b1 = sup2.subtract(uK); if (det2 !== det) det2.delete(); if (sup2 !== sup) sup2.delete(); det2 = a1; sup2 = b1; uK.delete(); }
    // slivers and loose pieces are removed by the caller (dropSlivers / splitLoose) in one pass at the end
    res = S.supportIsB ? { A: det2, B: sup2 } : { A: sup2, B: det2 };
  }
  [...U1.keep, ...U1.back, ...D1.keep, ...D1.back].forEach((p) => p.delete()); L.delete(); U.delete();
  return res;
}
// Preview of a flush cap: the support surface inside the line (grid cells), as triangle positions
function flushPreview(S) {
  const xs = S.p2.map((q) => q[0]), ys = S.p2.map((q) => q[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const st = Math.max((x1 - x0) / 60, (y1 - y0) / 60, 0.2), out = [];
  const P = (x, y) => onSupport(S, add(S.origin, add(mul(S.u, x), mul(S.v, y))));
  for (let x = x0; x < x1; x += st) for (let y = y0; y < y1; y += st) {
    if (!pip2(S.p2, x + st / 2, y + st / 2)) continue;
    const a = P(x, y), b = P(x + st, y), c = P(x + st, y + st), d = P(x, y + st);
    out.push(...a, ...b, ...c, ...a, ...c, ...d);
  }
  return new Float32Array(out);
}
// Where the model crosses the support surface near the line (preview of the new edge), as segment end points
function flushLine(T, S) {
  const cs = W.CrossSection.ofPolygons([S.p2], 'NonZero'), fp = cs.offset(S.grip ?? S.margin, 'Round', 2, 24); cs.delete();
  const polys = fp.toPolygons(), fb = fp.bounds(); fp.delete();
  const nV = T.pos.length / 3, hgt = new Float64Array(nV).fill(NaN);
  const zMin = Math.min(0, S.hMin) - S.margin - 1, zMax = Math.max(0, S.hMax) + S.margin;
  for (let i = 0; i < nV; i++) {
    const d = [T.pos[i * 3] - S.origin[0], T.pos[i * 3 + 1] - S.origin[1], T.pos[i * 3 + 2] - S.origin[2]];
    const x = dot(d, S.u), y = dot(d, S.v), h = dot(d, S.w) - qf(S.coef, x, y) - S.eps;
    if (h < zMin || h > zMax || x < fb.min[0] || y < fb.min[1] || x > fb.max[0] || y > fb.max[1]) continue;
    let inside = false; for (const poly of polys) if (pip2(poly, x, y)) inside = !inside;
    if (inside) hgt[i] = h;
  }
  const out = [];
  for (let f = 0; f < T.nT; f++) {
    const vs = [T.tri[f * 3], T.tri[f * 3 + 1], T.tri[f * 3 + 2]];
    if (vs.some((x) => Number.isNaN(hgt[x]))) continue;
    const pts = [];
    for (let k = 0; k < 3; k++) {
      const a = vs[k], b = vs[(k + 1) % 3]; if ((hgt[a] >= 0) === (hgt[b] >= 0)) continue;
      const t = hgt[a] / (hgt[a] - hgt[b]);
      pts.push([T.pos[a * 3] + (T.pos[b * 3] - T.pos[a * 3]) * t, T.pos[a * 3 + 1] + (T.pos[b * 3 + 1] - T.pos[a * 3 + 1]) * t, T.pos[a * 3 + 2] + (T.pos[b * 3 + 2] - T.pos[a * 3 + 2]) * t]);
    }
    if (pts.length === 2) out.push(...pts[0], ...pts[1]);
  }
  return new Float32Array(out);
}
export const withoutFlush = (c) => ({ ...c, flush: null, flushTris: null, flushLine: null, flushTop: null, flushSolid: null, pf: c.pf0 || c.pf });
// Flat cut face for a separation line: a plane placed depth below the lowest point of the line (inside the rest).
// The selection keeps its own cross-section as a stub down to the plane (the column lies slightly inside the
// line, so nothing next to it changes sides) and the rest gets a pocket for it; the visible seam stays on the
// line. Options: depth, wall angle (the stub narrows towards its end), tilt of the stub axis (forward/back and
// sideways, degrees, against the mean normal of the line) and shape ('line' or 'smooth' outline). The selection
// lies on the +w side.
const rotX = (p, a) => [p[0], p[1] * Math.cos(a) - p[2] * Math.sin(a), p[1] * Math.sin(a) + p[2] * Math.cos(a)];
const rotY = (p, a) => [p[0] * Math.cos(a) + p[2] * Math.sin(a), p[1], -p[0] * Math.sin(a) + p[2] * Math.cos(a)];
// Outer rim of a self-intersecting polygon (the largest filled piece), or null
function outerRim(p2) {
  const cs = W.CrossSection.ofPolygons([p2], 'NonZero');
  let best = null, bestA = 0;
  for (const piece of cs.decompose()) { const a = piece.area(); if (a > bestA) { if (best) best.delete(); best = piece; bestA = a; } else piece.delete(); }
  cs.delete();
  if (!best) return null;
  let ring = null, ringA = 0;
  for (const r of best.toPolygons()) { let a = 0; for (let i = 0; i < r.length; i++) { const q = r[i], t = r[(i + 1) % r.length]; a += q[0] * t[1] - t[0] * q[1]; } if (Math.abs(a) > ringA) { ringA = Math.abs(a); ring = r; } }
  best.delete();
  return ring && ring.length >= 3 && isSimple(ring) ? ring.map((q) => [q[0], q[1]]) : null;
}
// Offset of the stub in its frame (u, v) from the settings: sideways along the world x axis (+ right) and up or
// down along the world z axis (+ up), or forward and back (world y, + forward) for a stub pointing up or down
function stubShift(fr, o) {
  const sx = Math.max(-100, Math.min(100, o.shiftS || 0)), sy = Math.max(-100, Math.min(100, o.shiftV || 0));
  if (!sx && !sy) return null;
  const second = Math.abs(fr.w[2]) > 0.7 ? [0, -1, 0] : [0, 0, 1], off = add(mul([1, 0, 0], sx), mul(second, sy));
  return [dot(off, fr.u), dot(off, fr.v)];
}
function planeSurface(P, intoA, o = {}) {
  const depth = Math.max(0, Math.min(60, o.depth || 0)), deg = Math.PI / 180;
  // positive tilt moves the end of the stub (which points along -w) towards -y (forward) and +x (sideways)
  let w = intoA;
  if (o.tiltF) w = rotX(w, -Math.max(-60, Math.min(60, o.tiltF)) * deg);
  if (o.tiltS) w = rotY(w, -Math.max(-60, Math.min(60, o.tiltS)) * deg);
  w = norm(w);
  const n = P.length, c = mul(P.reduce((s, p) => add(s, p), [0, 0, 0]), 1 / n);
  const fr = frameOf(w);
  let p2 = P.map((p) => { const d = sub(p, c); return [dot(d, fr.u), dot(d, fr.v)]; });
  // A line that climbs steeply (round the base of a beak) can fold over itself seen along the stub direction, by
  // a sliver where it runs along a steep flank. The stub only needs the outline the line covers: its outer rim.
  if (!isSimple(p2)) p2 = outerRim(p2);
  if (!p2) return null;
  let D = 0; for (const q of p2) D = Math.max(D, Math.hypot(q[0], q[1]));
  const hs = P.map((p) => dot(sub(p, c), fr.w)), z0 = Math.min(...hs) - depth;
  const hl = hs.map((h) => h - z0);
  return { u: fr.u, v: fr.v, w: fr.w, origin: c, coef: [z0, 0, 0, 0, 0, 0], rms: 0, D, eps: 0, depth, sunk: true, plane: true,
    margin: -Math.min(0.3, 0.05 * D), smooth: o.shape === 'smooth' ? Math.min(3, Math.max(0.5, 0.08 * D)) : 0,
    angle: Math.max(0, Math.min(30, o.angle || 0)), tilted: !!(o.tiltF || o.tiltS),
    // round and rectangle stubs given in mm ignore the percentage; with automatic size it still scales them (a
    // percentage kept from older projects, shown only while it is not 100 %)
    size: (o.shape === 'rect' || o.shape === 'round') && o.rectW > 0 && o.rectH > 0 ? 1 : Math.max(10, Math.min(100, o.size || 100)) / 100, round: false,
    hMin: Math.min(...hl), hMax: Math.max(...hl), p2, supportIsB: true, shift: stubShift(fr, o),
    rect: o.shape === 'rect' || o.shape === 'round' ? stubRect(fr, o) : null };
}
// The rectangle the preview showed (world centre, main direction and size), in the frame of this stub: the cut
// places it there instead of working the place out again on the original, where it would come out slightly
// different
function stubAtFor(S, list) {
  let best = null, bd = Infinity;
  for (const a of list) {
    if (!a || !a.p) continue;
    const d = sub(a.p, S.origin), off = Math.abs(dot(d, S.w)), r = Math.hypot(dot(d, S.u), dot(d, S.v));
    if (r < 1.5 * S.D && off < S.D && r + off < bd) { bd = r + off; best = a; }
  }
  if (!best) return null;
  const d = sub(best.p, S.origin), ax = [dot(best.ax, S.u), dot(best.ax, S.v)], l = Math.hypot(ax[0], ax[1]);
  if (l < 0.5) return null;
  return { c: [dot(d, S.u), dot(d, S.v)], ax: [ax[0] / l, ax[1] / l], w: best.w, h: best.h, sl: best.sl, rl: best.rl, oval: best.oval };
}
// Rounded rectangle stub from the settings: width along the main direction of the cross-section, height across
// it, turned by rot degrees; 0 = automatic size (the largest such rectangle that fits)
function stubRect(fr, o) {
  const cl = (x, a, b) => Math.max(a, Math.min(b, Number(x) || 0));
  return { ax: [1, 0], w: cl(o.rectW, 0, 200), h: cl(o.rectH, 0, 200), rot: cl(o.rectRot, -180, 180), oval: o.shape === 'round' };
}
// Main direction of an outline (unit vector of the larger principal axis of its area)
function mainAxis(cs) {
  let A = 0, cx = 0, cy = 0, xx = 0, yy = 0, xy = 0;
  for (const ring of cs.toPolygons()) for (let i = 0; i < ring.length; i++) {
    const p = ring[i], q = ring[(i + 1) % ring.length], k = p[0] * q[1] - q[0] * p[1];
    A += k; cx += (p[0] + q[0]) * k; cy += (p[1] + q[1]) * k;
    xx += (p[0] * p[0] + p[0] * q[0] + q[0] * q[0]) * k; yy += (p[1] * p[1] + p[1] * q[1] + q[1] * q[1]) * k;
    xy += (p[0] * q[1] + 2 * p[0] * p[1] + 2 * q[0] * q[1] + q[0] * p[1]) * k;
  }
  if (Math.abs(A) < 1e-9) return [1, 0];
  A /= 2; cx /= 6 * A; cy /= 6 * A;
  const sxx = xx / 12 / A - cx * cx, syy = yy / 12 / A - cy * cy, sxy = xy / 24 / A - cx * cy;
  const a = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  return [Math.cos(a), Math.sin(a)];
}
// Automatic size of the rectangle: the outline's extent along the rectangle's axes, scaled down about the
// thickest spot until the rectangle lies inside the outline (at least the square in the thickest circle)
function rectFit(R, cs, t) {
  const a = Math.atan2(R.ax[1], R.ax[0]) + (R.rot * Math.PI) / 180, e = [Math.cos(a), Math.sin(a)], f = [-e[1], e[0]];
  let ew = 0, eh = 0;
  for (const ring of cs.toPolygons()) for (const q of ring) {
    const d = [q[0] - t.c[0], q[1] - t.c[1]];
    ew = Math.max(ew, Math.abs(d[0] * e[0] + d[1] * e[1])); eh = Math.max(eh, Math.abs(d[0] * f[0] + d[1] * f[1]));
  }
  const W0 = 2 * ew, H0 = 2 * eh, base = 1.4 * t.r;
  const fits = (w, h) => { const r = rectOutline(R, t.c, w, h); if (!r) return false; const a0 = r.area(), c = r.intersect(cs), ok = c.area() >= 0.995 * a0; r.delete(); c.delete(); return ok; };
  const grow = (ok, lo, hi) => { if (ok(hi)) return hi; for (let it = 0; it < 12; it++) { const m = (lo + hi) / 2; if (ok(m)) lo = m; else hi = m; } return lo; };
  // the same shape as the outline's extent first, then longer and wider as far as each still fits
  const k = grow((m) => fits(Math.max(base, m * W0), Math.max(base, m * H0)), 0, 1);
  let w = Math.max(base, k * W0), h = Math.max(base, k * H0);
  w = grow((x) => fits(x, h), w, Math.max(w, W0));
  h = grow((y) => fits(w, y), h, Math.max(h, H0));
  return [w, h];
}
const isCircle = (P) => Math.abs(P.w - P.h) < 0.05 * Math.max(P.w, P.h);
// Outline of the rounded rectangle (or of the circle / oval, R.oval) at centre c (stub frame), or null
function rectOutline(R, c, w, h) {
  const a = Math.atan2(R.ax[1], R.ax[0]) + (R.rot * Math.PI) / 180, ca = Math.cos(a), sa = Math.sin(a), pts = [];
  if (R.oval) {
    for (let k = 0; k < 48; k++) { const t = (2 * Math.PI * k) / 48, x = (w / 2) * Math.cos(t), y = (h / 2) * Math.sin(t); pts.push([c[0] + x * ca - y * sa, c[1] + x * sa + y * ca]); }
  } else {
    const rc = 0.15 * Math.min(w, h), hx = w / 2 - rc, hy = h / 2 - rc;
    for (const [qx, qy, a0] of [[hx, hy, 0], [-hx, hy, 90], [-hx, -hy, 180], [hx, -hy, 270]])
      for (let k = 0; k <= 8; k++) { const t = ((a0 + (90 * k) / 8) * Math.PI) / 180, x = qx + rc * Math.cos(t), y = qy + rc * Math.sin(t); pts.push([c[0] + x * ca - y * sa, c[1] + x * sa + y * ca]); }
  }
  const cs = W.CrossSection.ofPolygons([pts], 'Positive');
  if (cs.isEmpty()) { cs.delete(); return null; }
  return cs;
}
// Thickest spot of an outline: the deepest inward offset that still leaves something, and the middle of what is
// left there. Returns { c, r } or null.
function thickestSpot(cs) {
  const b = cs.bounds();
  let lo = 0, hi = Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1]) / 2;
  for (let it = 0; it < 14; it++) { const m = (lo + hi) / 2, o = cs.offset(-m, 'Round', 2, 24); if (o.isEmpty()) hi = m; else lo = m; o.delete(); }
  if (lo <= 0) return null;
  const core = cs.offset(-0.9 * lo, 'Round', 2, 24);
  let best = null; for (const p of core.decompose()) { if (!best || p.area() > best.area()) { if (best) best.delete(); best = p; } else p.delete(); }
  core.delete();
  if (!best) return null;
  const bb = best.bounds(); best.delete();
  return { c: [(bb.min[0] + bb.max[0]) / 2, (bb.min[1] + bb.max[1]) / 2], r: lo };
}
// A compact stub inside an outline: round = the largest circle at the thickest spot; size < 1 shrinks the stub
// about that spot (and keeps it inside the outline). Returns a new cross-section or null.
function compactOutline(cs, round, size) {
  const t = thickestSpot(cs); if (!t) return null;
  let out;
  if (round) { const ci = W.CrossSection.circle(t.r * size, 48); out = ci.translate(t.c); ci.delete(); }
  else {
    const a = cs.translate([-t.c[0], -t.c[1]]), b = a.scale([size, size]), c = b.translate(t.c);
    a.delete(); b.delete(); out = c.intersect(cs); c.delete();
  }
  if (out.isEmpty()) { out.delete(); return null; }
  return out;
}
// Top outline of the stub in the plane frame as a cross-section (margin, smoothing, size and round shape
// applied), or null. full: the whole outline of the line (margin only), used to find the material around it.
function topOutline(S, full = false) {
  const cs = W.CrossSection.ofPolygons([S.p2], 'NonZero');
  let fp = cs.offset(S.margin, 'Round', 2, 24); cs.delete();
  if (full) return fp;
  if (S.smooth > 0) { // close notches, then cut off spikes
    for (const r of [S.smooth, -S.smooth, -S.smooth, S.smooth]) { const f2 = fp.offset(r, 'Round', 2, 24); fp.delete(); fp = f2; }
  }
  if (S.round || S.size < 1) { const f2 = compactOutline(fp, S.round, S.size); fp.delete(); if (!f2) return null; fp = f2; }
  if (fp.isEmpty()) { fp.delete(); return null; }
  return fp;
}
// Outline of the stub in the plane frame: top outline (at zTop, above the line), scale of the end face (wall
// angle) about c2, end at zBot. base: a finished top outline (polygons) instead of the one from the line; full:
// the whole outline of the line as an upright prism. inset shrinks the outline and lifts the end (clearance).
function stubOutline(S, inset = 0, base = null, full = false) {
  let fp = base ? W.CrossSection.ofPolygons(base, 'NonZero') : topOutline(S, full);
  if (!fp) return null;
  if (inset > 0) { const f2 = fp.offset(-inset, 'Round', 2, 24); fp.delete(); fp = f2; }
  if (fp.isEmpty()) { fp.delete(); return null; }
  const b = fp.bounds(), c2 = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2];
  const zBot = S.coef[0] + inset, zTop = S.coef[0] + Math.max(0, S.hMax) + 0.5, H = zTop - zBot;
  const t = full ? 0 : Math.tan((S.angle * Math.PI) / 180) * H;
  const sx = Math.max(0.25, 1 - t / Math.max(1e-3, (b.max[0] - b.min[0]) / 2)), sy = Math.max(0.25, 1 - t / Math.max(1e-3, (b.max[1] - b.min[1]) / 2));
  const polys = fp.toPolygons(); fp.delete();
  return { polys, c2, sx, sy, zBot, zTop, H };
}
// Wall left round the stub inside the rest
const stubWall = (S) => Math.max(0.6, Math.min(1.2, 0.04 * S.D));
// Narrow lines (a thin brush stroke): the wall and the smoothing radius shrink so that a stub of at least
// STUB_MIN_WIDTH still fits inside the line; wide lines keep the full wall. outline: cross-section of the line.
const STUB_MIN_WIDTH = 1.4, STUB_MIN_WALL = 0.5;
function stubFit(S, outline) {
  const wall = stubWall(S), t = thickestSpot(outline);
  const w = t ? Math.max(STUB_MIN_WALL, Math.min(wall, t.r - STUB_MIN_WIDTH / 2)) : wall;
  // opening radius: at most what the free width left inside the wall allows
  const free = t ? Math.max(0.1, t.r - w) : Infinity;
  return { wall: w, open: (r) => Math.min(r, 0.9 * free) };
}
// Largest deviation (mm) when thinning the stub outline. The outline comes from slices of the model, so it has a
// vertex at every triangle edge it crosses, often only hundredths of a millimetre apart; extruded, such an outline
// gives side walls and an end face made of thousands of needle triangles. Far below what a printer resolves.
const STUB_SIMPLIFY = 0.03;
// The main piece of an outline (a thin bridge would give a stub with a loose rib), thinned, as polygons; null if
// nothing of at least 1 mm² is left. Consumes cs.
function stubMainPiece(cs) {
  let best = null; for (const p of cs.decompose()) { if (!best || p.area() > best.area()) { if (best) best.delete(); best = p; } else p.delete(); }
  cs.delete();
  if (!best || best.area() < 1) { if (best) best.delete(); return null; }
  const thin = best.simplify(STUB_SIMPLIFY); best.delete();
  const polys = thin.toPolygons(); thin.delete();
  return polys;
}
// Expected top outline of the stub for the previews: the outline asked for, a wall inside the line (as the cut
// makes it where the rest is solid all round), as polygons or null
function stubBase(S) {
  const want = topOutline(S); if (!want) return null;
  const full = topOutline(S, true), inner = full.offset(-stubFit(S, full).wall, 'Round', 2, 24); full.delete();
  const b = inner.intersect(want); inner.delete(); want.delete();
  return stubMainPiece(b);
}
const frameMat = (S) => [S.u[0], S.u[1], S.u[2], 0, S.v[0], S.v[1], S.v[2], 0, S.w[0], S.w[1], S.w[2], 0, S.origin[0], S.origin[1], S.origin[2], 1];
// Stub column as a solid (world coordinates), or null
function stubSolid(S, inset = 0, base = null, full = false) {
  const o = stubOutline(S, inset, base, full); if (!o) return null;
  const cs = W.CrossSection.ofPolygons(o.polys, 'NonZero'), c0 = cs.translate([-o.c2[0], -o.c2[1]]); cs.delete();
  // extrude with the small end on top, then flip so it points down to the plane
  const e = c0.extrude(o.H, 0, 0, [o.sx, o.sy]); c0.delete();
  const f = e.mirror([0, 0, 1]); e.delete();
  const t = f.translate([o.c2[0], o.c2[1], o.zTop]); f.delete();
  const m = t.transform(frameMat(S)); t.delete();
  return m;
}
// The stub as a triangle list (x, y, z per corner) for the preview, or null
function stubTriangles(S, base = stubBase(S)) {
  if (!base) return null;
  const M0 = stubSolid(S, 0, base); if (!M0) return null;
  // only the part below the lowest point of the line, where the stub sits in the rest
  const zLine = S.coef[0] + Math.max(0, S.hMin), M = M0.trimByPlane(mul(S.w, -1), -(zLine + dot(S.origin, S.w))); M0.delete();
  if (M.isEmpty()) { M.delete(); return null; }
  const m = M.getMesh(); M.delete();
  const P = m.vertProperties, n = m.numProp, tv = m.triVerts, out = new Float32Array(tv.length * 3);
  for (let i = 0; i < tv.length; i++) for (let k = 0; k < 3; k++) out[i * 3 + k] = P[tv[i] * n + k];
  return out;
}
// Preview of the stub: the outline where it enters the rest (at the lowest point of the line), the outline at its
// end and a few edges between them (segment end points), and the end face as triangles
function stubPreview(S, base = stubBase(S)) {
  if (!base) return null;
  const o = stubOutline(S, 0, base); if (!o) return null;
  const M = (x, y, z) => add(S.origin, add(add(mul(S.u, x), mul(S.v, y)), mul(S.w, z)));
  const zLine = S.coef[0] + Math.max(0, S.hMin); // top outline at the lowest point of the line
  const k = (o.zTop - zLine) / o.H; // scale at that height
  const at = (q, z, f) => M(o.c2[0] + (q[0] - o.c2[0]) * f[0], o.c2[1] + (q[1] - o.c2[1]) * f[1], z);
  const fTop = [1 - (1 - o.sx) * k, 1 - (1 - o.sy) * k], fBot = [o.sx, o.sy];
  const top = [], line = [], tris = [];
  for (const poly of o.polys) {
    const n = poly.length, step = Math.max(1, Math.floor(n / 12));
    for (let i = 0; i < n; i++) {
      const q = poly[i], q1 = poly[(i + 1) % n];
      top.push(...at(q, zLine, fTop), ...at(q1, zLine, fTop));
      line.push(...at(q, o.zBot, fBot), ...at(q1, o.zBot, fBot));
      if (i % step === 0) line.push(...at(q, zLine, fTop), ...at(q, o.zBot, fBot));
    }
  }
  const flat = o.polys.flat();
  for (const t of W.triangulate(o.polys, 1e-6)) for (const i of t) tris.push(...at(flat[i], o.zBot, fBot));
  return { top: new Float32Array(top), line: new Float32Array(line), tris: new Float32Array(tris) };
}
// Tests whether a solid shares surface with the old cut face (its triangles as consecutive point triples)
function capToucher(capPts) {
  const cell = 2, grid = new Map(), key = (x, y, z) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
  for (let t = 0; t + 2 < capPts.length; t += 3) {
    const a = capPts[t], b = capPts[t + 1], c = capPts[t + 2];
    const lo = [0, 1, 2].map((k) => Math.floor(Math.min(a[k], b[k], c[k]) / cell)), hi = [0, 1, 2].map((k) => Math.floor(Math.max(a[k], b[k], c[k]) / cell));
    for (let i = lo[0]; i <= hi[0]; i++) for (let j = lo[1]; j <= hi[1]; j++) for (let k = lo[2]; k <= hi[2]; k++) { const g = `${i},${j},${k}`; if (!grid.has(g)) grid.set(g, []); grid.get(g).push(t); }
  }
  const onTri = (p, t) => {
    const a = capPts[t], b = capPts[t + 1], c = capPts[t + 2], e1 = sub(b, a), e2 = sub(c, a), nn = cross(e1, e2), l = len(nn);
    if (l < 1e-12) return false;
    const d = sub(p, a); if (Math.abs(dot(d, nn)) / l > 2e-3) return false;
    const d00 = dot(e1, e1), d01 = dot(e1, e2), d11 = dot(e2, e2), d20 = dot(d, e1), d21 = dot(d, e2), den = d00 * d11 - d01 * d01;
    const v = (d11 * d20 - d01 * d21) / den, w = (d00 * d21 - d01 * d20) / den;
    return v >= -1e-4 && w >= -1e-4 && v + w <= 1 + 1e-4;
  };
  return (m) => {
    const g = m.getMesh(), vp = g.vertProperties, np = g.numProp; let hits = 0;
    for (let i = 0; i < vp.length; i += np) {
      const p = [vp[i], vp[i + 1], vp[i + 2]], L = grid.get(key(p[0], p[1], p[2]));
      if (L && L.some((t) => onTri(p, t)) && ++hits >= 3) return true;
    }
    return false;
  };
}
// Sunk plane cut: the material of the rest inside the stub column that touches the old cut face goes to the
// selection (made smaller by the clearance), the rest keeps the exact pocket. Below the lowest point of the line
// the stub is a clean prism that fits inside the rest with a wall all round: where the column would leave the
// model (the line runs down the side of a head), its outline is pulled in instead of following the surface in
// ragged strips. Returns null if nothing came out.
// Split a tool into shorter edges (at most `frac` of its size, at least `minLen` mm). Booleans test every triangle
// pair whose bounding boxes overlap, and a long sliver triangle of an extruded outline overlaps thousands of
// triangles of a fine model: on detailed meshes this alone can take many seconds. The shape stays exactly the
// same; only flat faces of the tool get more triangles. Consumes M.
function refineTool(M, minLen, frac) {
  if (!M) return M;
  const b = M.boundingBox(), d = Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]);
  const r = M.refineToLength(Math.max(minLen, d * frac)); M.delete(); return r;
}
// Space below the old cut face (the cap over the line), down to beneath the end of the stub, as a solid in world
// coordinates, or null. Stub and pocket are clipped to it: where the line climbs steeply (round the base of a
// beak, under an eye), a straight column through the line also contains material of the rest that lies beside
// the line above the cap, such as the underside of an eye. Without the clip the pocket would hollow it out from
// below and the stub would hook into it.
// The cap is sampled on a grid in the stub frame (highest cap point over each grid point, so a cap that folds
// back on itself near a steep line still gives one clean surface) and built as one height field over the stub
// outline. The top is lifted a little above the cap, so the stub overlaps the selected part instead of touching
// it face to face (coincident faces leave slivers in booleans).
const UNDER_CAP_LIFT = 0.3;
const NO_ROOM = { empty: true }; // the cap covers no place of the stub outline
// The stub is as long below the cap everywhere as it is below the lowest point of the line: its end follows the cap
// instead of lying flat. With a flat end a line that climbs steeply gives a tall wedge reaching deep into the rest;
// this way the stub stays one even length, and as a vertical sweep of the cap it still slides straight out.
// Grid step for the space below the cap: fine enough for small models as well (scales with the size of the line)
const underCapStep = (S) => Math.max(0.02, Math.min(0.5, stubWall(S) / 2, (S.D || 50) / 80));
function underCapSolid(S, capPts, base, step, lift = UNDER_CAP_LIFT) {
  const { u, v, w, origin: c } = S;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const poly of base) for (const q of poly) { x0 = Math.min(x0, q[0]); y0 = Math.min(y0, q[1]); x1 = Math.max(x1, q[0]); y1 = Math.max(y1, q[1]); }
  if (!(x1 > x0 && y1 > y0)) return null;
  x0 -= 2 * step; y0 -= 2 * step; x1 += 2 * step; y1 += 2 * step;
  const nx = Math.ceil((x1 - x0) / step), ny = Math.ceil((y1 - y0) / step);
  if (nx * ny > 250000) return null;
  const zb = S.coef[0] - 1, H = new Float64Array((nx + 1) * (ny + 1)).fill(-Infinity);
  const loc = (p) => { const d = sub(p, c); return [dot(d, u), dot(d, v), dot(d, w)]; };
  for (let t = 0; t + 2 < capPts.length; t += 3) {
    const a = loc(capPts[t]), b = loc(capPts[t + 1]), q = loc(capPts[t + 2]);
    const den = (b[1] - q[1]) * (a[0] - q[0]) + (q[0] - b[0]) * (a[1] - q[1]);
    if (Math.abs(den) < 1e-12) continue;
    const i0 = Math.max(0, Math.floor((Math.min(a[0], b[0], q[0]) - x0) / step)), i1 = Math.min(nx, Math.ceil((Math.max(a[0], b[0], q[0]) - x0) / step));
    const j0 = Math.max(0, Math.floor((Math.min(a[1], b[1], q[1]) - y0) / step)), j1 = Math.min(ny, Math.ceil((Math.max(a[1], b[1], q[1]) - y0) / step));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const x = x0 + i * step, y = y0 + j * step;
      const l1 = ((b[1] - q[1]) * (x - q[0]) + (q[0] - b[0]) * (y - q[1])) / den, l2 = ((q[1] - a[1]) * (x - q[0]) + (a[0] - q[0]) * (y - q[1])) / den, l3 = 1 - l1 - l2;
      if (l1 < -1e-9 || l2 < -1e-9 || l3 < -1e-9) continue;
      const z = l1 * a[2] + l2 * b[2] + l3 * q[2], k = j * (nx + 1) + i;
      if (z > H[k]) H[k] = z;
    }
  }
  // End of the stub: the cap moved down by the stub length, smoothed, so the end is a calm surface instead of
  // copying every bump of the cut face; never closer to the cap than half the stub length
  const nx1 = nx + 1, E = new Float64Array(H.length);
  {
    const rad = Math.max(1, Math.round((S.D || 50) / 12 / step)), A = new Float64Array(H.length), Cn = new Float64Array(H.length), A2 = new Float64Array(H.length), C2 = new Float64Array(H.length);
    for (let k = 0; k < H.length; k++) if (H[k] > -Infinity) { A[k] = H[k]; Cn[k] = 1; }
    for (let j = 0; j <= ny; j++) { let sa = 0, sc = 0; for (let i = -rad; i <= nx + rad; i++) { const a = i + rad, b = i - rad - 1; if (a <= nx) { sa += A[j * nx1 + a]; sc += Cn[j * nx1 + a]; } if (b >= 0) { sa -= A[j * nx1 + b]; sc -= Cn[j * nx1 + b]; } if (i >= 0 && i <= nx) { A2[j * nx1 + i] = sa; C2[j * nx1 + i] = sc; } } }
    for (let i = 0; i <= nx; i++) { let sa = 0, sc = 0; for (let j = -rad; j <= ny + rad; j++) { const a = j + rad, b = j - rad - 1; if (a <= ny) { sa += A2[a * nx1 + i]; sc += C2[a * nx1 + i]; } if (b >= 0) { sa -= A2[b * nx1 + i]; sc -= C2[b * nx1 + i]; } if (j >= 0 && j <= ny) { A[j * nx1 + i] = sa; Cn[j * nx1 + i] = sc; } } }
    const len = Math.max(0, S.hMin);
    for (let k = 0; k < H.length; k++) E[k] = H[k] > -Infinity ? Math.min(H[k] - 0.5 * len, A[k] / Cn[k] - len) : zb;
  }
  // grid points the cap does not cover (outside the line) allow nothing
  let any = false;
  for (let k = 0; k < H.length; k++) { if (H[k] === -Infinity) H[k] = zb + 0.01; else { H[k] = Math.max(zb + 0.01, H[k] + lift); any = true; } }
  if (!any) return NO_ROOM;
  const N = (nx + 1) * (ny + 1), pos = new Float32Array(N * 6), tri = [];
  const put = (k, x, y, z) => { const p = add(add(add(c, mul(u, x)), mul(v, y)), mul(w, z)); pos[k * 3] = p[0]; pos[k * 3 + 1] = p[1]; pos[k * 3 + 2] = p[2]; };
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) { const k = j * (nx + 1) + i, x = x0 + i * step, y = y0 + j * step; put(k, x, y, H[k]); put(N + k, x, y, Math.min(H[k] - 0.01, Math.max(zb, E[k]))); }
  const id = (i, j) => j * (nx + 1) + i;
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const a = id(i, j), b = id(i + 1, j), q = id(i + 1, j + 1), d = id(i, j + 1);
    tri.push(a, b, q, a, q, d, N + a, N + q, N + b, N + a, N + d, N + q);
  }
  const side = (a, b) => tri.push(a, N + a, N + b, a, N + b, b);
  for (let i = 0; i < nx; i++) { side(id(i, 0), id(i + 1, 0)); side(id(i + 1, ny), id(i, ny)); }
  for (let j = 0; j < ny; j++) { side(id(0, j + 1), id(0, j)); side(id(nx, j), id(nx, j + 1)); }
  // the triangles above face outwards in a right-handed frame
  if (dot(cross(u, v), w) < 0) for (let k = 0; k < tri.length; k += 3) { const t = tri[k]; tri[k] = tri[k + 1]; tri[k + 1] = t; }
  try {
    const m = manifoldFromMesh({ pos, tri: Uint32Array.from(tri) });
    if (m.isEmpty() || !(m.volume() > 0)) { m.delete(); return null; }
    // the flat grid has far more triangles than its shape needs; fewer keep the booleans with it fast
    const r = m.simplify(step / 5); m.delete();
    return r;
  } catch (e) { return null; }
}
// Where the stub goes, in the stub frame: inside the line, where the model is solid over the whole stub length
// below the cut face (the space below the cap), with a wall to every surface taken off. Size and round shape
// are applied about the thickest spot of that area, so the stub sits in the middle of the material that can hold
// it. solid: the model around the line (both sides of the cut). Returns polygons or null if no place is left.
function stubPlace(S, solid, capPts) {
  const inner = stubArea(S, solid, capPts);
  if (!inner) { S.shiftLimited = false; S.rectLimited = false; S.place = null; return null; }
  return stubPlaceIn(S, inner);
}
// The area where the middle of the stub wall may run (inside the line, clear of hollows, a wall away from every
// surface), in the stub frame; null if there is none. Depends only on the line, the stub frame and its length,
// not on the size, shape or offset of the stub.
function stubArea(S, solid, capPts) {
  const { u, v, w, origin: c } = S;
  // the space below the cap itself, without the overlap into the selected part (only the rest is tested)
  const U0 = underCapSolid(S, capPts, lineOutline(S), underCapStep(S), -0.05);
  if (!U0 || U0 === NO_ROOM) return null;
  // kept inside the stub column, which the local cut window is sized for
  const C = stubSolid(S, 0, null, true), U = C ? U0.intersect(C) : U0; if (C) { C.delete(); U0.delete(); }
  const inv = [u[0], v[0], w[0], 0, u[1], v[1], w[1], 0, u[2], v[2], w[2], 0, -dot(u, c), -dot(v, c), -dot(w, c), 1];
  // empty space inside U (beyond a surface of the model), seen along the stub; slivers along faces are ignored
  // radius for a calm, printable outline: the smoothing asked for, otherwise half the wall
  const calm = S.smooth > 0 ? S.smooth : 0.5 * stubWall(S);
  const inside = solid.intersect(U), holes = U.subtract(inside), minVol = 1e-6 * S.D * S.D * S.D, keep = [];
  for (const p of holes.decompose()) { if (p.volume() > minVol) keep.push(p); else p.delete(); }
  holes.delete(); inside.delete(); U.delete();
  let area = topOutline(S, true);
  if (S.smooth > 0) for (const r of [S.smooth, -S.smooth, -S.smooth, S.smooth]) { const f2 = area.offset(r, 'Round', 2, 24); area.delete(); area = f2; }
  if (keep.length) {
    const hm = W.Manifold.union(keep); keep.forEach((p) => p.delete());
    const hl = hm.transform(inv); hm.delete();
    // seen along the stub, faces of a hole that run along the stub give zero-width slivers: opened away
    const sh0 = hl.project(); hl.delete();
    const sh1 = sh0.offset(-0.05, 'Miter', 2), sh2 = sh1.offset(0.05, 'Miter', 2); sh0.delete(); sh1.delete();
    // closed (notches filled): only adds to what is ruled out, and keeps the stub outline calm
    const sh3 = sh2.offset(calm, 'Round', 2, 24), shadow = sh3.offset(-calm, 'Round', 2, 24); sh2.delete(); sh3.delete();
    const a2 = area.subtract(shadow); area.delete(); shadow.delete(); area = a2;
  }
  // the hole outlines run along the outline of the line in places: zero-width remains would stop the offset
  { const a2 = area.simplify(0.01); area.delete(); area = a2; }
  const fit = stubFit(S, area), in0 = area.offset(-fit.wall, 'Round', 2, 24); area.delete();
  // opened (spikes and thin tongues removed): stays inside the allowed area
  const calmOpen = fit.open(calm);
  const in1 = in0.offset(-calmOpen, 'Round', 2, 24), inner = in1.offset(calmOpen, 'Round', 2, 24); in0.delete(); in1.delete();
  return inner;
}
// The stub outline within that area: size, shape and offset as set (inner is used up)
function stubPlaceIn(S, inner) {
  let best = null; for (const p of inner.decompose()) { if (!best || p.area() > best.area()) { if (best) best.delete(); best = p; } else p.delete(); }
  S.shiftLimited = false; S.rectLimited = false; S.place = null;
  if (S.rect && S.at && S.at.oval !== undefined && S.at.oval !== !!S.rect.oval) S.at = null;
  if (!best || best.area() < 1) { if (best) best.delete(); inner.delete(); return null; }
  if (S.rect) {
    // rounded rectangle at the thickest spot (plus the offset). It always stays a whole rectangle: moved, it stops
    // where it would leave the allowed area; too large for its place, it is made smaller about its middle
    const t = thickestSpot(best);
    if (!t) { best.delete(); inner.delete(); return null; }
    const R = { ...S.rect, ax: S.at ? S.at.ax : mainAxis(best) };
    // automatic size: the largest rectangle along the main direction, or the largest circle at the thickest spot
    const fit = S.at || (R.w > 0 && R.h > 0) ? null : R.oval ? [1.96 * t.r, 1.96 * t.r] : rectFit(R, best, t);
    best.delete();
    let w = S.at ? S.at.w : R.w > 0 ? R.w : fit[0] * S.size, h = S.at ? S.at.h : R.h > 0 ? R.h : fit[1] * S.size;
    // the preview's place was found on the working mesh: on the original it may run into the wall by a little,
    // up to a third of the wall, rather than move or shrink away from what the preview showed
    const slack = S.at ? 0.7 * stubWall(S) / 2 : 0;
    const fits = (c, k = 1) => { const r = rectOutline(R, c, Math.max(0.1, w * k - slack), Math.max(0.1, h * k - slack)); if (!r) return false; const a0 = r.area(), x = r.intersect(inner), ok = x.area() >= 0.995 * a0; r.delete(); x.delete(); return ok; };
    const bisect = (ok, lo = 0, hi = 1) => { for (let it = 0; it < 14; it++) { const m = (lo + hi) / 2; if (ok(m)) lo = m; else hi = m; } return lo; };
    // the place asked for: the place the preview showed, else the thickest spot plus the offset. Where it does not
    // fit, the stub stays at the nearest place that does fit, measured from the place asked for (searched in rings
    // round it, so it never jumps to the far side of a hollow such as an earlier cut)
    const goal = S.at ? S.at.c : S.shift ? [t.c[0] + S.shift[0], t.c[1] + S.shift[1]] : t.c;
    const near = (g, k, rings = true) => {
      if (fits(g, k)) return g;
      if (rings) for (let r0 = 0, r = 0.1; r <= 2 * S.D + 1; r0 = r, r *= 1.15) {
        const n = Math.max(16, Math.min(48, Math.ceil((2 * Math.PI * r) / 0.25)));
        for (let i = 0; i < n; i++) {
          const a = (2 * Math.PI * i) / n, d = [Math.cos(a), Math.sin(a)], pt = (x) => [g[0] + x * d[0], g[1] + x * d[1]];
          if (!fits(pt(r), k)) continue;
          let lo = r0, hi = r; for (let it = 0; it < 10; it++) { const m = (lo + hi) / 2; if (fits(pt(m), k)) hi = m; else lo = m; }
          return pt(hi);
        }
      }
      // asked for far outside the line: the nearest fitting place on the way back to the thickest spot
      const at = (q) => [t.c[0] + q * (g[0] - t.c[0]), t.c[1] + q * (g[1] - t.c[1])];
      for (let i = 64; i > 0; i--) if (fits(at((i - 1) / 64), k)) { let lo = (i - 1) / 64, hi = i / 64; for (let it = 0; it < 12; it++) { const m = (lo + hi) / 2; if (fits(at(m), k)) lo = m; else hi = m; } return at(lo); }
      return null;
    };
    let c = goal;
    if (S.at) { S.shiftLimited = !!S.at.sl; S.rectLimited = !!S.at.rl; }
    if (!fits(c)) {
      const q = near(goal, 1);
      // (a stub that was not moved only drifts by what lies between the working mesh and the original: no note)
      if (q) { c = q; if (S.shift) S.shiftLimited = true; }
      else {
        // no room for this size: the largest size that fits on the way back to the thickest spot, nearest to the
        // place asked for
        let k = 0, q2 = null;
        for (let k1 = 0.9; k1 > 0.05 && !q2; k1 -= 0.1) { q2 = near(goal, k1, false); if (q2) k = k1; }
        if (q2) { if (q2 !== goal) { c = q2; if (S.shift) S.shiftLimited = true; } k = bisect((m) => fits(c, m), k, Math.min(1, k + 0.1)); }
        w *= k; h *= k; S.rectLimited = true;
      }
    }
    // where a stub of this size may sit (its middle area shown while dragging)
    const allowed = inner.toPolygons();
    if (w * h < 1) { inner.delete(); return null; }
    const r = rectOutline(R, c, w, h);
    if (!r) { inner.delete(); return null; }
    best = r.intersect(inner); r.delete(); inner.delete();
    S.place = { c, w, h, rot: R.rot, ax: R.ax, z: S.coef[0] + S.hMin, auto: !(R.w > 0 && R.h > 0), oval: !!R.oval, allowed, t0: t.c };
    if (best.area() < 1) { best.delete(); return null; }
    return stubMainPiece(best);
  }
  if (S.round || S.size < 1) { const f2 = compactOutline(best, S.round, S.size); best.delete(); if (!f2) { inner.delete(); return null; } best = f2; }
  // moved by hand: only as far as the allowed area reaches (the stub must not break through a surface)
  if (S.shift) {
    const t = best.translate(S.shift), a0 = t.area(), c = t.intersect(inner); t.delete(); best.delete(); best = c;
    if (best.area() < 0.97 * a0) S.shiftLimited = true;
  }
  inner.delete();
  return stubMainPiece(best);
}
// The whole outline of the line as polygons (bounds for the space below the cap)
function lineOutline(S) { const f = topOutline(S, true), p = f.toPolygons(); f.delete(); return p; }
// Edges of a solid where its faces meet at an angle (outline of the stub for the preview), as point pairs
function featureEdges(m, deg = 30) {
  const g = m.getMesh(), P = g.vertProperties, np = g.numProp, tv = g.triVerts, nT = tv.length / 3;
  const pt = (i) => [P[i * np], P[i * np + 1], P[i * np + 2]], nrm = [], edges = new Map();
  for (let t = 0; t < nT; t++) {
    const a = pt(tv[t * 3]), b = pt(tv[t * 3 + 1]), q = pt(tv[t * 3 + 2]), n = cross(sub(b, a), sub(q, a)), l = Math.hypot(n[0], n[1], n[2]) || 1;
    nrm.push([n[0] / l, n[1] / l, n[2] / l]);
    for (let k = 0; k < 3; k++) { const i = tv[t * 3 + k], j = tv[t * 3 + (k + 1) % 3], key = i < j ? i * nT * 3 + j : j * nT * 3 + i; const e = edges.get(key); if (e) e.push(t); else edges.set(key, [i, j, t]); }
  }
  const c = Math.cos((deg * Math.PI) / 180), out = [];
  for (const e of edges.values()) if (e.length < 4 || dot(nrm[e[2]], nrm[e[3]]) < c) out.push(...pt(e[0]), ...pt(e[1]));
  return new Float32Array(out);
}
// The stub as the cut will make it, computed on the working mesh around the line, for the preview: outline
// polygons, triangles and edges; { base: null } if no stub fits; undefined if it cannot be computed.
// The space below the cap and the allowed area of a stub for the preview are kept for the last few lines and stub
// frames: a change of size, shape or offset alone (every drag of a handle) then only places the stub again.
const STUB_AREA_KEEP = 3, stubAreas = [];
const STUB_AREA_SKIP = new Set(['rect', 'shift', 'size', 'round', 'at', 'place', 'shiftLimited', 'rectLimited', 'tooSmall', 'steep']);
function previewArea(S, T0, capPts) {
  let cs = 0; for (const q of capPts) cs += q[0] * 1.3 + q[1] * 1.7 + q[2] * 1.1;
  const key = JSON.stringify(S, (k, x) => (STUB_AREA_SKIP.has(k) ? undefined : x)) + '|' + capPts.length + '|' + cs;
  const hit = stubAreas.find((e) => e.T0 === T0 && e.key === key);
  if (hit) return hit;
  const e = { T0, key, U: null, inner: null, none: false };
  let near = null;
  try {
    const U = underCapSolid(S, capPts, lineOutline(S), underCapStep(S));
    if (U === NO_ROOM) e.none = true;
    else if (!U) return undefined;
    else {
      e.U = U;
      const bb = U.boundingBox(), box = bbGrow({ min: Array.from(bb.min), max: Array.from(bb.max) }, 1);
      const cb = clipToBox(T0.pos, T0.tri, box, { pos: T0.pos, tri: T0.tri });
      if (!cb.near.tri.length) { U.delete(); return undefined; }
      near = new W.Manifold(new W.Mesh({ numProp: 3, vertProperties: cb.near.pos, triVerts: cb.near.tri }));
      e.inner = stubArea(S, near, capPts);
    }
  } catch (err) { if (e.U) e.U.delete(); throw err; }
  finally { if (near) near.delete(); }
  stubAreas.unshift(e);
  while (stubAreas.length > STUB_AREA_KEEP) { const x = stubAreas.pop(); if (x.U) x.U.delete(); if (x.inner) x.inner.delete(); }
  return e;
}
function previewStub(S, T0, capPts) {
  let M = null;
  try {
    const A = previewArea(S, T0, capPts);
    if (!A) return undefined;
    if (A.none) return { base: null };
    const U = A.U;
    // (the kept area is copied: placing the stub uses its area up)
    const base = A.inner ? stubPlaceIn(S, A.inner.translate([0, 0])) : null;
    if (!A.inner) { S.shiftLimited = false; S.rectLimited = false; S.place = null; }
    if (!base) return { base: null };
    const P = stubSolid(S, 0, base); if (!P) return { base: null };
    M = P.intersect(U); P.delete();
    if (M.isEmpty()) return { base: null };
    const g = M.getMesh(), vp = g.vertProperties, n = g.numProp, tv = g.triVerts, tris = new Float32Array(tv.length * 3);
    for (let i = 0; i < tv.length; i++) for (let k = 0; k < 3; k++) tris[i * 3 + k] = vp[tv[i] * n + k];
    // handles of a rectangle stub are drawn halfway along the stub, so they lie over it from any side
    if (S.place) {
      let lo = Infinity, hi = -Infinity;
      for (let i = 0; i < vp.length; i += n) { const h = (vp[i] - S.origin[0]) * S.w[0] + (vp[i + 1] - S.origin[1]) * S.w[1] + (vp[i + 2] - S.origin[2]) * S.w[2]; if (h < lo) lo = h; if (h > hi) hi = h; }
      S.place.z = (lo + hi) / 2;
    }
    return { base, tris, edges: featureEdges(M) };
  } catch (e) { return undefined; }
  finally { if (M) M.delete(); }
}
function planeSplit(A, B, S, capPts, tol, body) {
  S.tooSmall = false; S.steep = false;
  const C = stubSolid(S, 0, null, true); if (!C) return null;
  // The column only selects material (it is not part of the result), so it can be split finely
  const Cr = refineTool(C.refineToLength(1e9), 0.5, 0.05);
  const up = B.intersect(Cr); Cr.delete();
  const touches = capToucher(capPts), keep = [], other = [];
  for (const p of up.decompose()) { if (p.volume() > 1e-4 && touches(p)) keep.push(p); else if (p.volume() > 1e-4) other.push(p); else p.delete(); }
  up.delete();
  if (!keep.length) { other.forEach((p) => p.delete()); C.delete(); return null; }
  const uK = W.Manifold.union(keep); keep.forEach((p) => p.delete());
  const { w } = S;
  const drop = () => other.forEach((p) => p.delete());
  // The stub fills the space below the cap (an even stub length under the cut face) where the model is solid
  // all round it (see underCapSolid, stubPlace)
  const U0 = underCapSolid(S, capPts, lineOutline(S), underCapStep(S));
  if (!U0 || U0 === NO_ROOM) { if (U0) S.steep = true; uK.delete(); drop(); C.delete(); return null; }
  // kept inside the column, which the local cut window is sized for
  const U = U0.intersect(C); U0.delete();
  const base = stubPlace(S, body, capPts);
  if (!base) { U.delete(); uK.delete(); drop(); C.delete(); S.tooSmall = true; return null; }
  // stub and pocket end up in the parts: coarser, so their flat faces get only a few more triangles
  let P1 = refineTool(stubSolid(S, 0, base), 2, 0.2), Ps = tol > 0 ? refineTool(stubSolid(S, tol, base), 2, 0.2) : null;
  if (!P1) { U.delete(); uK.delete(); drop(); C.delete(); if (Ps) Ps.delete(); return null; }
  { const r = P1.intersect(U); P1.delete(); P1 = r; }
  // the stub keeps the play at its end as well: the space below the cap moved up by it
  if (Ps) { const Ut = U.translate(mul(w, tol)), r = Ps.intersect(Ut); Ut.delete(); Ps.delete(); Ps = r; }
  U.delete();
  C.delete();
  // Pocket and stub are cut with the stub solids themselves, not with their intersection with B: that intersection
  // shares the cut face with A and B, and booleans on coincident faces leave needle-shaped slivers and tiny
  // tunnels around the opening. The stub solids lie inside the column, so only column material that does not
  // belong to this line has to be spared.
  uK.delete();
  let stub = body.intersect(Ps || P1), pocket = P1;
  if (Ps) Ps.delete();
  if (other.length) {
    const o = W.Manifold.union(other); drop();
    const s2 = stub.subtract(o), p2 = pocket.subtract(o);
    stub.delete(); pocket.delete(); o.delete(); stub = s2; pocket = p2;
  }
  const vol = stub.volume();
  if (vol < 1e-3) { stub.delete(); pocket.delete(); return null; }
  const A2 = A.add(stub), B2 = B.subtract(pocket), hold = stub.translate([0, 0, 0]);
  stub.delete(); pocket.delete();
  return { A: A2, B: B2, vol, hold };
}
// Attach the support surface to the caps that have one; also moves the frame for connectors onto it
function attachSupport(T0, plan, opts = {}) {
  const T = plan.T;
  let maxD = 0;
  for (const cap of plan.caps) {
    const P = cap.loop.map((v) => [T.pos[v * 3], T.pos[v * 3 + 1], T.pos[v * 3 + 2]]);
    let S = opts.face === 'plane' ? planeSurface(P, (cap.pf || cap).normal, opts) : findSupport(T0, P, plan.lab, cap.loop);
    cap.noStub = !S && opts.face === 'plane'; cap.flatNoStub = false;
    if (!S) continue;
    if (S.rect && opts.stubAt) S.at = stubAtFor(S, opts.stubAt);
    // An almost flat line with no depth needs no stub (it would only be a ragged recess a fraction of a millimetre
    // deep): the cut face follows the line there
    if (S.sunk && S.hMax < Math.max(0.8, 0.04 * S.D)) {
      // The cut face of an almost flat line goes flush with the surface around it instead of following the
      // line, which on a scanned or generated surface is a ragged strip of triangle-sized steps
      const F = opts.face === 'plane' ? findSupport(T0, P, plan.lab, cap.loop) : null;
      if (!F) { cap.flatNoStub = true; continue; }
      S = F;
    }
    // Frame for connectors: the support surface at the middle of the line, normal into the selection
    const intoA = S.supportIsB ? S.w : mul(S.w, -1), v2 = S.supportIsB ? S.v : mul(S.v, -1);
    const center = onSupport(S, S.origin);
    const poly2 = P.map((p) => { const d = sub(p, center); return [dot(d, S.u), dot(d, v2)]; });
    cap.flush = S; cap.pf0 = cap.pf; maxD = Math.max(maxD, S.D);
    cap.pf = { center, basis: { u: S.u, v: v2, w: intoA }, normal: intoA, poly2 };
    // a selection below its line that the stub cannot hold is cut as a column (see sunkenCut): the preview shows
    // that instead of a stub the cut would not make
    if (S.plane && plan.caps.length === 1 && plan.lab && isSunken(measureSunken(plan, cap)) && !stubHoldsSunken(plan, S)) {
      cap.flush = null; cap.pf = cap.pf0; cap.columnCut = true; continue;
    }
    cap.columnCut = false;
    if (S.sunk) {
      let base = stubBase(S), pv;
      // the preview shows the stub as the cut makes it, computed on the working mesh (the cut computes it again on
      // the real material); the worker plans without it
      if (base && opts.preview !== false) { const PV = (q) => q < plan.extra.base ? [T.pos[q * 3], T.pos[q * 3 + 1], T.pos[q * 3 + 2]] : plan.extra.list[q - plan.extra.base]; const capPts = []; for (const t of cap.tris) for (const q of t) capPts.push(PV(q)); pv = previewStub(S, T0, capPts); if (pv) base = pv.base; }
      const sp = stubPreview(S, base);
      // too small for a stub: the preview shows the cut face along the line, the cut leaves the stub out with a note
      S.tooSmall = !sp; cap.flushTris = sp ? sp.tris : null;
      cap.flushLine = sp ? (pv && pv.edges) || sp.line : null; cap.flushTop = sp && !(pv && pv.edges) ? sp.top : null;
      cap.flushSolid = sp ? (pv && pv.tris) || stubTriangles(S, base) : null;
    }
    else { cap.flushTris = flushPreview(S); cap.flushLine = flushLine(T, S); }
  }
  // A stub only by default on the main seams: small side lines (a strand of hair touching the collar) keep a cut
  // face that follows the line unless the stub is switched on for them
  for (const cap of plan.caps) if (cap.flush && cap.flush.sunk) cap.flush.auto = cap.flush.D >= 0.4 * maxD;
}

// Cap triangles as positions (for the preview)
export function capPositions(T0, plan, cap) {
  if (cap.flushTris) return cap.flushTris;
  const T = plan.T;
  const out = [];
  const P = (v) => v < plan.extra.base ? [T.pos[v * 3], T.pos[v * 3 + 1], T.pos[v * 3 + 2]] : plan.extra.list[v - plan.extra.base];
  for (const t of cap.tris) for (const v of t) out.push(...P(v));
  return new Float32Array(out);
}

// Where the cap over a line leaves the model. A cap spans its line like a soap film; when the line runs over a
// groove or along a gap (a boot rim around a leg), the film can cross that air and the selected part would get a
// lid of material that was never there. Returns the cap triangles whose centre lies outside the model by more
// than tol (mm): their area (mm²), the largest depth (mm), their bounding box, their indices in capPositions and one
// box per triangle, or null when the cap stays inside.
// Only the triangles of the model below and above the cap are tested (a vertical ray, odd crossings = inside).
// Spots count from tol on; a cap counts as leaving the model only once some spot lies CAP_OUT_MIN or more outside.
// Thinner overhangs (a fold of the surface such as an eyelid, bridged by the cap) are kept: trimming them is slow
// and mostly cuts a strip of the selection off, which then has to stay anyway.
// With withHide only { keep } is returned: the cap as the preview shows it (see previewHide).
const CAP_OUT_TOL = 0.05, CAP_OUT_MIN = 1.0;
export function capOutsideBody(plan, cap, tol = CAP_OUT_TOL, withHide = false) {
  const T = plan.T, P = T.pos, I = T.tri, nT = I.length / 3;
  const C = capPositions(null, plan, cap), nC = C.length / 9;
  if (!nC) return null;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < C.length; i += 3) for (let k = 0; k < 3; k++) { if (C[i + k] < lo[k]) lo[k] = C[i + k]; if (C[i + k] > hi[k]) hi[k] = C[i + k]; }
  // triangles of the model in the column above and below the cap
  const sub = [];
  for (let t = 0; t < nT; t++) {
    const a = I[t * 3] * 3, b = I[t * 3 + 1] * 3, c = I[t * 3 + 2] * 3;
    if (Math.max(P[a], P[b], P[c]) < lo[0] || Math.min(P[a], P[b], P[c]) > hi[0] || Math.max(P[a + 1], P[b + 1], P[c + 1]) < lo[1] || Math.min(P[a + 1], P[b + 1], P[c + 1]) > hi[1]) continue;
    sub.push(t);
  }
  if (!sub.length) return null;
  const G = Math.max(4, Math.min(256, Math.ceil(Math.sqrt(sub.length / 4))));
  const sx = (hi[0] - lo[0]) / G || 1, sy = (hi[1] - lo[1]) / G || 1;
  const cell = (x, y) => [Math.min(G - 1, Math.max(0, Math.floor((x - lo[0]) / sx))), Math.min(G - 1, Math.max(0, Math.floor((y - lo[1]) / sy)))];
  const cnt = new Uint32Array(G * G + 1);
  const span = (t) => { const a = I[t * 3] * 3, b = I[t * 3 + 1] * 3, c = I[t * 3 + 2] * 3; const p = cell(Math.min(P[a], P[b], P[c]), Math.min(P[a + 1], P[b + 1], P[c + 1])), q = cell(Math.max(P[a], P[b], P[c]), Math.max(P[a + 1], P[b + 1], P[c + 1])); return [p[0], q[0], p[1], q[1]]; };
  for (const t of sub) { const [i0, i1, j0, j1] = span(t); for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) cnt[j * G + i + 1]++; }
  for (let c = 0; c < G * G; c++) cnt[c + 1] += cnt[c];
  const fill = cnt.slice(0, G * G), list = new Uint32Array(cnt[G * G]);
  for (const t of sub) { const [i0, i1, j0, j1] = span(t); for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) list[fill[j * G + i]++] = t; }
  // a slightly skewed point so that the ray never runs exactly through an edge or a vertex of the model
  const inside = (x0, y0, z) => {
    const x = x0 + sx * 1.234e-5, y = y0 + sy * 2.345e-5, [i, j] = cell(x, y), c = j * G + i; let n = 0;
    // nearest crossing above or below (vertical distance to the surface): an upper bound of the true distance
    inside.dz = Infinity;
    for (let q = cnt[c]; q < cnt[c + 1]; q++) {
      const t = list[q], a = I[t * 3] * 3, b = I[t * 3 + 1] * 3, d = I[t * 3 + 2] * 3;
      const ax = P[a] - x, ay = P[a + 1] - y, bx = P[b] - x, by = P[b + 1] - y, cx = P[d] - x, cy = P[d + 1] - y;
      const w0 = bx * cy - by * cx, w1 = cx * ay - cy * ax, w2 = ax * by - ay * bx;
      if (!((w0 > 0 && w1 > 0 && w2 > 0) || (w0 < 0 && w1 < 0 && w2 < 0))) continue;
      const zc = (w0 * P[a + 2] + w1 * P[b + 2] + w2 * P[d + 2]) / (w0 + w1 + w2);
      if (zc > z) n++;
      if (Math.abs(zc - z) < inside.dz) inside.dz = Math.abs(zc - z);
    }
    return n % 2 === 1;
  };
  const outs = [];
  for (let f = 0; f < nC; f++) {
    const o = f * 9, m = [0, 1, 2].map((k) => (C[o + k] + C[o + 3 + k] + C[o + 6 + k]) / 3);
    if (!inside(m[0], m[1], m[2])) outs.push(f);
  }
  if (withHide) return { keep: previewHide(C, nC, inside, sub, T, tol) };
  if (!outs.length) return null;
  // depth: distance to the nearest model triangle, found through a hash of the triangles near the cap
  const H = 1.5, key = (i, j, k) => (i * 73856093) ^ (j * 19349663) ^ (k * 83492791), hash = new Map();
  // only the triangles within reach of the spots outside
  const olo = [Infinity, Infinity, Infinity], ohi = [-Infinity, -Infinity, -Infinity];
  for (const f of outs) for (let s = 0; s < 9; s += 3) for (let k = 0; k < 3; k++) { const x = C[f * 9 + s + k]; if (x < olo[k]) olo[k] = x; if (x > ohi[k]) ohi[k] = x; }
  for (let k = 0; k < 3; k++) { olo[k] -= 2 * H; ohi[k] += 2 * H; }
  for (const t of sub) {
    const a = I[t * 3] * 3, b = I[t * 3 + 1] * 3, c = I[t * 3 + 2] * 3;
    let far = false;
    for (let k = 0; k < 3 && !far; k++) far = Math.max(P[a + k], P[b + k], P[c + k]) < olo[k] || Math.min(P[a + k], P[b + k], P[c + k]) > ohi[k];
    if (far) continue;
    const mn = [0, 1, 2].map((k) => Math.floor(Math.min(P[a + k], P[b + k], P[c + k]) / H)), mx = [0, 1, 2].map((k) => Math.floor(Math.max(P[a + k], P[b + k], P[c + k]) / H));
    for (let i = mn[0]; i <= mx[0]; i++) for (let j = mn[1]; j <= mx[1]; j++) for (let k = mn[2]; k <= mx[2]; k++) { const h = key(i, j, k); let l = hash.get(h); if (!l) hash.set(h, (l = [])); l.push(t); }
  }
  const near = (m, r) => {
    const ci = m.map((x) => Math.floor(x / H)), seen = new Set();
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) {
      const l = hash.get(key(ci[0] + i, ci[1] + j, ci[2] + k)); if (!l) continue;
      for (const t of l) {
        if (seen.has(t)) continue; seen.add(t);
        const a = I[t * 3] * 3, b = I[t * 3 + 1] * 3, c = I[t * 3 + 2] * 3;
        const q = closestOnTri(m, [P[a], P[a + 1], P[a + 2]], [P[b], P[b + 1], P[b + 2]], [P[c], P[c + 1], P[c + 2]]);
        if (q && q.d < r) return true;
      }
    }
    return false;
  };
  // first only whether any spot lies CAP_OUT_MIN or more outside (stops at the first triangle closer than that)
  const cen = (f) => [0, 1, 2].map((k) => (C[f * 9 + k] + C[f * 9 + 3 + k] + C[f * 9 + 6 + k]) / 3);
  if (!outs.some((f) => !near(cen(f), CAP_OUT_MIN))) return null;
  let area = 0, depth = 0; const blo = [Infinity, Infinity, Infinity], bhi = [-Infinity, -Infinity, -Infinity], tris = [], boxes = [];
  for (const f of outs) {
    const o = f * 9, m = [0, 1, 2].map((k) => (C[o + k] + C[o + 3 + k] + C[o + 6 + k]) / 3);
    const ci = m.map((x) => Math.floor(x / H));
    let d2 = Infinity; const seen = new Set();
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) {
      const l = hash.get(key(ci[0] + i, ci[1] + j, ci[2] + k)); if (!l) continue;
      for (const t of l) {
        if (seen.has(t)) continue; seen.add(t);
        const a = I[t * 3] * 3, b = I[t * 3 + 1] * 3, c = I[t * 3 + 2] * 3;
        const q = closestOnTri(m, [P[a], P[a + 1], P[a + 2]], [P[b], P[b + 1], P[b + 2]], [P[c], P[c + 1], P[c + 2]]);
        if (q && q.d * q.d < d2) d2 = q.d * q.d;
      }
    }
    // nothing within reach: deeper than the hash reaches
    const d = Math.min(Math.sqrt(d2), H);
    if (d <= tol) continue;
    const u = [C[o + 3] - C[o], C[o + 4] - C[o + 1], C[o + 5] - C[o + 2]], v = [C[o + 6] - C[o], C[o + 7] - C[o + 1], C[o + 8] - C[o + 2]];
    area += 0.5 * len(cross(u, v)); depth = Math.max(depth, d); tris.push(f);
    const tl0 = [Infinity, Infinity, Infinity], th0 = [-Infinity, -Infinity, -Infinity];
    for (let s = 0; s < 9; s += 3) for (let k = 0; k < 3; k++) { const x = C[o + s + k]; blo[k] = Math.min(blo[k], x); bhi[k] = Math.max(bhi[k], x); tl0[k] = Math.min(tl0[k], x); th0[k] = Math.max(th0[k], x); }
    boxes.push({ min: tl0, max: th0 });
  }
  if (!(depth >= CAP_OUT_MIN)) return null;
  return { area, depth, box: { min: blo, max: bhi }, tris, boxes };
}
// The cap as the preview shows it (positions, 9 per triangle): everything that lies outside the model by more than
// tol is left out, however little, also where the cut keeps a thin bridge (under CAP_OUT_MIN; it lies inside the gap
// and is not seen on the part). A piece counts as outside when its centre, a corner or the middle of an edge lies
// outside. "Outside" is the parity test plus a check that no model triangle lies within tol (points on the
// line sit on the surface and can fall either way); that check only looks at the cells around each point.
function previewHide(C, nC, inside, sub, T, tol) {
  // cells about two triangles wide: few triangles per cell, and a point looks at one cell or a few
  const P = T.pos, I = T.tri, H = Math.max(4 * tol, 2 * (T.refLen || 0.5));
  const key = (i, j, k) => (i * 73856093) ^ (j * 19349663) ^ (k * 83492791);
  // the hash of model triangles is built on first use: a cap with nothing outside needs none
  let hash = null;
  const build = () => {
    hash = new Map();
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < C.length; i += 3) for (let k = 0; k < 3; k++) { if (C[i + k] < lo[k]) lo[k] = C[i + k]; if (C[i + k] > hi[k]) hi[k] = C[i + k]; }
    for (const t of sub) {
      const a = I[t * 3] * 3, b = I[t * 3 + 1] * 3, c = I[t * 3 + 2] * 3;
      let far = false;
      for (let k = 0; k < 3 && !far; k++) far = Math.max(P[a + k], P[b + k], P[c + k]) < lo[k] - H || Math.min(P[a + k], P[b + k], P[c + k]) > hi[k] + H;
      if (far) continue;
      const mn = [0, 1, 2].map((k) => Math.floor(Math.min(P[a + k], P[b + k], P[c + k]) / H)), mx = [0, 1, 2].map((k) => Math.floor(Math.max(P[a + k], P[b + k], P[c + k]) / H));
      for (let i = mn[0]; i <= mx[0]; i++) for (let j = mn[1]; j <= mx[1]; j++) for (let k = mn[2]; k <= mx[2]; k++) { const h = key(i, j, k); let l = hash.get(h); if (!l) hash.set(h, (l = [])); l.push(t); }
    }
  };
  const near = (x, y, z) => {
    if (!hash) build();
    const m = [x, y, z];
    // only the cells the ball of radius tol around the point reaches (mostly just one)
    const c0 = m.map((v) => Math.floor((v - tol) / H)), c1 = m.map((v) => Math.floor((v + tol) / H));
    for (let i = c0[0]; i <= c1[0]; i++) for (let j = c0[1]; j <= c1[1]; j++) for (let k = c0[2]; k <= c1[2]; k++) {
      const l = hash.get(key(i, j, k)); if (!l) continue;
      for (const t of l) {
        const a = I[t * 3] * 3, b = I[t * 3 + 1] * 3, c = I[t * 3 + 2] * 3;
        const q = closestOnTri(m, [P[a], P[a + 1], P[a + 2]], [P[b], P[b + 1], P[b + 2]], [P[c], P[c + 1], P[c + 2]]);
        if (q && q.d <= tol) return true;
      }
    }
    return false;
  };
  // a surface crossed within tol straight above or below is near for sure: the slower search is not needed then
  const out = (x, y, z) => !inside(x, y, z) && inside.dz > tol && !near(x, y, z);
  // A cap triangle (often 2 mm and more) can lie inside the model for the most part and reach into a gap with one
  // corner: such triangles are split into quarters, up to four times, and the pieces reaching outside are left out
  // (what of them lies inside the model is hidden by the model anyway)
  const keep = [];
  const tri = (a, b, c, level) => {
    const mab = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2], mbc = [(b[0] + c[0]) / 2, (b[1] + c[1]) / 2, (b[2] + c[2]) / 2], mca = [(c[0] + a[0]) / 2, (c[1] + a[1]) / 2, (c[2] + a[2]) / 2];
    const m = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
    const pts = [a, b, c, mab, mbc, mca, m], o = pts.map((q) => out(q[0], q[1], q[2]));
    const nOut = o.reduce((n, x) => n + x, 0);
    if (!nOut) { keep.push(...a, ...b, ...c); return; }
    if (level === 0) return;
    if (nOut === 7) return;
    tri(a, mab, mca, level - 1); tri(mab, b, mbc, level - 1); tri(mca, mbc, c, level - 1); tri(mab, mbc, mca, level - 1);
  };
  // split down to pieces of about PREVIEW_PIECE mm (small triangles of a fine model are taken as they are)
  const PREVIEW_PIECE = 0.25;
  for (let f = 0; f < nC; f++) {
    const o = f * 9, a = [C[o], C[o + 1], C[o + 2]], b = [C[o + 3], C[o + 4], C[o + 5]], c = [C[o + 6], C[o + 7], C[o + 8]];
    const e = Math.max(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]), Math.hypot(b[0] - c[0], b[1] - c[1], b[2] - c[2]), Math.hypot(c[0] - a[0], c[1] - a[1], c[2] - a[2]));
    tri(a, b, c, Math.max(0, Math.min(4, Math.ceil(Math.log2(e / PREVIEW_PIECE)))));
  }
  return Float32Array.from(keep);
}

// Largest circle within the cap (centre + radius), in plane coordinates
function inscribed(poly2) {
  const cs = W.CrossSection.ofPolygons([poly2], 'NonZero');
  let lo = 0, hi = Math.sqrt(Math.max(cs.area(), 1e-6));
  for (let i = 0; i < 18; i++) { const m = (lo + hi) / 2; const o = cs.offset(-m, 'Round', 2, 16); const e = o.isEmpty(); o.delete(); if (e) hi = m; else lo = m; }
  const o = cs.offset(-lo * 0.92, 'Round', 2, 16);
  const parts = o.decompose(); o.delete();
  let best = null;
  for (const p of parts) { const a = p.area(); if (!best || a > best.a) { const b = p.bounds(); best = { a, c: [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2] }; } p.delete(); }
  const r = lo;
  const inner = (d) => { const q = cs.offset(-d, 'Round', 2, 16); const polys = q.toPolygons(); const b = q.bounds(); q.delete(); return { polys, b }; };
  const res = { center: best ? best.c : [0, 0], radius: r, inner, free: () => cs.delete() };
  return res;
}

// Height of the cap at a point (plane coordinates): ray along the normal against the cap triangles
function liftToCap(T, plan, cap, q, F = cap.pf || cap) {
  const P = (v) => v < plan.extra.base ? [T.pos[v * 3], T.pos[v * 3 + 1], T.pos[v * 3 + 2]] : plan.extra.list[v - plan.extra.base];
  const o = add(add(F.center, mul(F.basis.u, q[0])), mul(F.basis.v, q[1]));
  if (cap.flush) return onSupport(cap.flush, o);
  const d = F.normal;
  let bestT = null;
  for (const t of cap.tris) {
    const a = P(t[0]), b = P(t[1]), c = P(t[2]);
    const e1 = sub(b, a), e2 = sub(c, a), p = cross(d, e2), det = dot(e1, p);
    if (Math.abs(det) < 1e-12) continue;
    const s = sub(o, a), uu = dot(s, p) / det; if (uu < -1e-6 || uu > 1 + 1e-6) continue;
    const qq = cross(s, e1), vv = dot(d, qq) / det; if (vv < -1e-6 || uu + vv > 1 + 1e-6) continue;
    const tt = dot(e2, qq) / det;
    if (bestT === null || Math.abs(tt) < Math.abs(bestT)) bestT = tt;
  }
  return add(o, mul(d, bestT ?? 0));
}

// How far does the cut face lie below the base point within radius r around q (plane coordinates), measured
// against N, i.e. towards the selected part A? Returns >= 0 mm.
function capRelief(T, plan, cap, q, r, N, base) {
  let deep = 0;
  for (let k = 0; k < 24; k++) {
    const rr = k < 16 ? r : r * 0.5, a = (k < 16 ? k / 16 : (k - 16) / 8) * Math.PI * 2;
    const p = liftToCap(T, plan, cap, [q[0] + rr * Math.cos(a), q[1] + rr * Math.sin(a)]);
    deep = Math.max(deep, -dot(sub(p, base), N));
  }
  return deep;
}

// ---------- Execute the cut ----------
// capOpts[i]: {type: 'flat'|'plug', height, taper, size(0..1), tol}
// conn: connector as in core (dowel/peg/magnet) for flat caps, optional
// The two closed solids on both sides of the separation line: A = selection, B = rest
export function regionBuildAB(plan) {
  const r = regionFaceArrays(plan);
  try { return { A: manifoldFromMesh(r.a), B: manifoldFromMesh(r.b) }; } catch (e) { throw lineError(e); }
}
export const lineError = (e) => new Error(tl('Die Trennlinie ließ sich nicht schließen. Etwas andere Punkte setzen (Details: {msg})', { msg: e.message || e }));
// The same as arrays
export function regionFaceArrays(plan) {
  const T = plan.T;
  const selFaces = [], restFaces = [];
  for (let f = 0; f < T.nT; f++) (plan.lab[f] ? selFaces : restFaces).push(f);
  const capA = [], capB = [];
  for (const c of plan.caps) for (const t of c.tris) { capA.push(t); capB.push([t[0], t[2], t[1]]); }
  if (selFaces.length < 4 || restFaces.length < 4) throw new Error(tl('Die Auswahl ist zu klein für einen Schnitt (nur {n} Dreiecke, nötig sind mindestens 4). Bitte ein größeres Stück auswählen.', { n: Math.min(selFaces.length, restFaces.length) }));
  return { a: faceArrays(T, selFaces, capA, plan.extra), b: faceArrays(T, restFaces, capB, plan.extra) };
}
// Whether the body may hold pockets of earlier cuts (see keepWithinBody); a model that was never cut has none
const HOLLOW = { check: true };
export function executeRegionCut(body, T0, plan, capOpts, conn, opts = {}) {
  const was = HOLLOW.check;
  HOLLOW.check = opts.cutBefore !== false;
  try { return regionCutRun(body, T0, plan, capOpts, conn); } finally { HOLLOW.check = was; }
}
function regionCutRun(body, T0, plan, capOpts, conn) {
  // Inserts are built from the line itself: no flush cut there
  // ... and no stub where it is switched off for the line
  const noFlush = (c, o) => !!(c.flush && o && (o.type === 'insert' || (c.flush.sunk && !(o.stub ?? c.flush.auto ?? true))));
  if (plan.caps.some((c, i) => noFlush(c, capOpts[i]))) plan = { ...plan, caps: plan.caps.map((c, i) => (noFlush(c, capOpts[i]) ? withoutFlush(c) : c)) };
  // A selection lying below its separation line (a sunken eye, a recess) cannot be closed with the cap over the
  // line: the selected part would come out inside-out and the rest would keep a lid over the recess. Such a line
  // is cut as a column through the line instead (see sunkenCut).
  ({ plan, capOpts } = sunkenCut(plan, capOpts));
  const ab = regionFaceArrays(plan);
  // Fast path: booleans only in small boxes around the separation lines, the rest of the model is taken over
  // unchanged. Falls back to the booleans on the whole parts if anything does not fit.
  if (LOCAL_CUT.on) {
    try { const r = localRegionCut(body, plan, capOpts, conn, ab); if (r) { LOCAL_CUT.last = 'local'; return r; } }
    catch (e) { if (!(e instanceof LocalMiss)) LOCAL_CUT.error = e; LOCAL_CUT.why = e.message; }
  }
  LOCAL_CUT.last = 'full';
  const bodyM = body instanceof W.Manifold ? body : manifoldFromMesh(body.getMesh ? arraysOf(body) : body);
  try {
    let A, B;
    try { A = manifoldFromMesh(ab.a); B = manifoldFromMesh(ab.b); } catch (e) { throw lineError(e); }
    // a plain cap that leaves the model (see capOutsideBody) is trimmed to the body like the local path does
    const leaves = plan.caps.some((c, i) => !(capOpts[i] && capOpts[i].type === 'insert') && capOutsideBody(plan, withoutFlush(c)));
    const ctx = { A, B, body: bodyM, T: plan.T, plan, capOpts, conn, notes: [], pinsTotal: 0, dowelProto: null, stubs: 0, holds: [], leaves };
    const all = plan.caps.map((c, i) => i);
    regionCapsFlush(ctx, all);
    regionCapsMain(ctx, all);
    keepWithinBody(ctx, null);
    looseBackToRest(ctx);
    const Bs = splitLoose(ctx.B), A2 = dropSlivers(ctx.A);
    // If the rest falls apart (e.g. a base only held by the cut-out region), every piece becomes its own part
    return { parts: [Bs[0], A2, ...Bs.slice(1)], dowel: ctx.dowelProto, pinsTotal: ctx.pinsTotal, notes: sortNotes(ctx.notes), stubs: ctx.stubs, restPieces: Bs.length };
  } finally { if (bodyM !== body) bodyM.delete(); }
}
// Sunken separation lines: where the selected surface lies below the cap that closes the line (a recessed eye, the
// floor of a hollow), the selection closed with the cap is inside-out there and the rest gets a lid over the
// recess. measureSunken compares the selection with the cap along the normal of the line (projected volumes below
// and above it, the highest and lowest selected point). Only single-line selections are checked: with several
// lines the selected faces cannot be told apart per line here.
const SUNKEN_MIN = 0.02; // mm³ below the cap that are ignored (triangulation noise along the line)
const DEEP_BELOW = 0.3; // mm: selected surface this far below the cap counts in deep (mm²)
const SUNKEN_FLOOR = 1.2; // mm of material left under the deepest selected point of a sunken line cut
export function measureSunken(plan, cap) {
  const T = plan.T, F = cap.pf0 || cap.pf || cap, n = F.normal, c0 = F.center, u = F.basis.u, v = cross(n, u);
  const PV = (k) => (k < plan.extra.base ? [T.pos[k * 3], T.pos[k * 3 + 1], T.pos[k * 3 + 2]] : plan.extra.list[k - plan.extra.base]);
  const fr = (p) => { const d = sub(p, c0); return [dot(d, u), dot(d, v), dot(d, n)]; };
  // Cap triangles in the frame of the line, in a 2D hash grid
  const tris = cap.tris.map((t) => t.map((k) => fr(PV(k))));
  let ext = 0; for (const t of tris) for (const q of t) ext = Math.max(ext, Math.abs(q[0]), Math.abs(q[1]));
  const cell = Math.max(0.05, ext / 64), grid = new Map(), key = (i, j) => i * 100003 + j;
  tris.forEach((t, ti) => {
    const i0 = Math.floor(Math.min(t[0][0], t[1][0], t[2][0]) / cell), i1 = Math.floor(Math.max(t[0][0], t[1][0], t[2][0]) / cell);
    const j0 = Math.floor(Math.min(t[0][1], t[1][1], t[2][1]) / cell), j1 = Math.floor(Math.max(t[0][1], t[1][1], t[2][1]) / cell);
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) { const k = key(i, j); let L = grid.get(k); if (!L) grid.set(k, (L = [])); L.push(ti); }
  });
  const capH = (x, y) => {
    const L = grid.get(key(Math.floor(x / cell), Math.floor(y / cell))); if (!L) return null;
    for (const ti of L) {
      const [a, b, c] = tris[ti], d = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]); if (Math.abs(d) < 1e-12) continue;
      const l1 = ((b[1] - c[1]) * (x - c[0]) + (c[0] - b[0]) * (y - c[1])) / d, l2 = ((c[1] - a[1]) * (x - c[0]) + (a[0] - c[0]) * (y - c[1])) / d, l3 = 1 - l1 - l2;
      if (l1 >= -1e-6 && l2 >= -1e-6 && l3 >= -1e-6) return l1 * a[2] + l2 * b[2] + l3 * c[2];
    }
    return null;
  };
  let below = 0, above = 0, zSel = -Infinity, zLow = Infinity, deep = 0;
  for (let f = 0; f < T.nT; f++) {
    if (!plan.lab[f]) continue;
    const q = fr([T.cen[f * 3], T.cen[f * 3 + 1], T.cen[f * 3 + 2]]);
    const h = capH(q[0], q[1]); if (h === null) continue;
    for (let k = 0; k < 3; k++) { const z = fr(PV(T.tri[f * 3 + k]))[2]; if (z > zSel) zSel = z; if (z < zLow) zLow = z; }
    const a = T.area[f] * Math.abs(T.nrm[f * 3] * n[0] + T.nrm[f * 3 + 1] * n[1] + T.nrm[f * 3 + 2] * n[2]), dz = q[2] - h;
    if (dz < 0) below -= dz * a; else above += dz * a;
    if (dz < -DEEP_BELOW) deep += T.area[f];
  }
  return { below, above, deep, zSel: Number.isFinite(zSel) ? zSel : 0, zLow: Number.isFinite(zLow) ? zLow : 0 };
}
export const isSunken = (m) => m.below > SUNKEN_MIN && m.below > 0.1 * m.above;
// A sunken line becomes a straight column through the line (an insert without clearance) reaching SUNKEN_FLOOR
// below the deepest selected point: the cut part is everything of the body inside the column, the rest gets the
// matching pocket. A chosen insert keeps its clearance and wall angle but gets at least that depth.
// A straight cut with a stub copes with a selection below its line as long as the whole selection lies above the
// end of the stub (the column takes everything above it): then no column cut is needed
function stubHoldsSunken(plan, S) {
  if (!S || !S.plane || !S.sunk || !plan.lab) return false;
  const T = plan.T, z0 = S.coef[0] + Math.min(0.3, 0.25 * S.depth);
  for (let f = 0; f < T.nT; f++) {
    if (!plan.lab[f]) continue;
    for (let k = 0; k < 3; k++) { const q = T.tri[f * 3 + k]; if ((T.pos[q * 3] - S.origin[0]) * S.w[0] + (T.pos[q * 3 + 1] - S.origin[1]) * S.w[1] + (T.pos[q * 3 + 2] - S.origin[2]) * S.w[2] < z0) return false; }
  }
  return true;
}
function sunkenCut(plan, capOpts) {
  if (plan.caps.length !== 1) return { plan, capOpts };
  const cap0 = plan.caps[0], o = capOpts[0] || { type: 'flat' };
  if (o.type !== 'insert' && cap0.flush && stubHoldsSunken(plan, cap0.flush)) return { plan, capOpts };
  const m = measureSunken(plan, cap0);
  if (!isSunken(m)) return { plan, capOpts };
  const cap = cap0.flush ? withoutFlush(cap0) : cap0;
  const floor = -m.zLow + SUNKEN_FLOOR;
  const ins = o.type === 'insert';
  const depth = ins ? Math.max(o.depth || 2, floor) : floor;
  const note = ins
    ? (depth > (o.depth || 2) + 1e-6 ? tl('Einsatz 1: Die Auswahl liegt vertieft, die Tasche reicht deshalb {d} mm tief ({f} mm unter dem tiefsten Punkt).', { d: fmt1(depth), f: fmt1(SUNKEN_FLOOR) }) : '')
    : tl('Trennlinie 1: Die Auswahl liegt vertieft unter ihrem Rand. Sie wurde als Stück mit geraden Wänden bis {f} mm unter ihren tiefsten Punkt herausgeschnitten, ohne Spiel. Für Spiel die Schnittart „Einsatz“ wählen.', { f: fmt1(SUNKEN_FLOOR) });
  const opt = ins ? { ...o, depth, sunken: m, sunkenNote: note } : { type: 'insert', depth, tol: 0, angle: 0, sunken: m, sunkenNote: note };
  return { plan: { ...plan, caps: [cap] }, capOpts: [opt] };
}
// Switch and diagnostics for the local booleans (tests compare both paths)
export const LOCAL_CUT = { on: true, last: '', why: '', error: null };
const arraysOf = (m) => { const g = m.getMesh(); if (g.numProp === 3) return { pos: g.vertProperties, tri: g.triVerts }; const n = g.vertProperties.length / g.numProp, pos = new Float32Array(n * 3); for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) pos[i * 3 + k] = g.vertProperties[i * g.numProp + k]; return { pos, tri: g.triVerts }; };
// Notes in the order of the full path: support surfaces of all lines first, then inserts and connectors
const sortNotes = (notes) => notes.map((n, k) => ({ ...n, k })).sort((a, b) => a.ph - b.ph || a.i - b.i || a.k - b.k).map((n) => n.s);
// Flush cuts on a support surface (not for inserts: their pocket is built from the line itself)
function regionCapsFlush(ctx, idxs) {
  const { plan, capOpts } = ctx, T = plan.T;
  const PV = (v) => v < plan.extra.base ? [T.pos[v * 3], T.pos[v * 3 + 1], T.pos[v * 3 + 2]] : plan.extra.list[v - plan.extra.base];
  for (const i of idxs) {
    const cap = plan.caps[i];
    // a stub was asked for but its outline could not be formed: say so instead of leaving it out silently
    if (!cap.flush && cap.noStub && capOpts[i] && capOpts[i].type === 'flat' && capOpts[i].stub !== false) ctx.notes.push({ ph: 0, i, s: tl('Trennlinie {i}: Stummel ließ sich nicht bilden, die Schnittfläche folgt der Linie.', { i: i + 1 }) });
    if (!cap.flush || (capOpts[i] && capOpts[i].type === 'insert')) { ctx.unheld = true; continue; }
    const capPts = []; for (const t of cap.tris) for (const v of t) capPts.push(PV(v));
    const S = cap.flush, tol = capOpts[i] && capOpts[i].tol > 0 ? capOpts[i].tol : 0;
    const r = S.sunk ? planeSplit(ctx.A, ctx.B, S, capPts, tol, ctx.body) : flushSplit(ctx.A, ctx.B, S, capPts);
    if (r) { ctx.A.delete(); ctx.B.delete(); ctx.A = r.A; ctx.B = r.B; if (r.hold) ctx.holds.push(r.hold); else ctx.unheld = true; } else { ctx.unheld = true; cap.flushFailed = true; if (S.sunk) ctx.notes.push({ ph: 0, i, s: S.steep ? tl('Trennlinie {i}: Die Linie steigt hier so steil an, dass ein Stummel neben der Linie durch die Oberfläche brechen würde, die Schnittfläche folgt der Linie. Abhilfe: Stummel per Neigung kippen oder die Linie flacher setzen.', { i: i + 1 }) : S.tooSmall ? (S.shift ? tl('Trennlinie {i}: Stummel so weit verschoben, dass kein Platz mehr bleibt, die Schnittfläche folgt der Linie. Bitte „Mittig ausrichten“.', { i: i + 1 }) : tl('Trennlinie {i}: Stummel wäre zu klein (Querschnitt unter 1 mm²), bitte Größe erhöhen, die Schnittfläche folgt der Linie.', { i: i + 1 })) : tl('Trennlinie {i}: Stummel ließ sich nicht bilden, die Schnittfläche folgt der Linie.', { i: i + 1 }) }); continue; }
    if (S.sunk) ctx.stubs++;
    if (S.sunk) ctx.notes.push({ ph: 0, i, s: tl('Trennlinie {i}: Stummel {d} mm unter der Linie', { i: i + 1, d: fmt1(S.depth) }) + (S.angle > 0 ? ', ' + tl('Wand {a}°', { a: fmt1(S.angle) }) : '') + ', ' + tl('Spiel {t} mm.', { t: tol.toLocaleString(locale) }) + (S.rectLimited ? ' ' + (S.rect.oval ? tl('Stummel verkleinert auf {w} × {h} mm: größer passt er hier nicht, ohne durch die Oberfläche zu brechen.', { w: fmt1(S.place.w), h: fmt1(S.place.h) }) : tl('Rechteck verkleinert auf {w} × {h} mm: größer passt es hier nicht, ohne durch die Oberfläche zu brechen.', { w: fmt1(S.place.w), h: fmt1(S.place.h) })) : '') + (S.place && S.rect.oval && isCircle(S.place) ? ' ' + tl('Runder Stummel: das Teil kann sich in der Aufnahme drehen. Ein Oval (Breite ungleich Höhe) hält es in seiner Lage.') : '') + (S.shiftLimited ? ' ' + tl('Beim Verschieben begrenzt: weiter würde der Stummel durch die Oberfläche brechen.') : '') });
  }
}
// No part may hold material where the model was hollow before the cut. Cutting around a part that was cut out
// earlier (an eye around its pupil) selects the walls of that part's pocket, and they reach below the cap that
// closes the new line: the side closed with that cap then counts the pocket as solid, and the pocket is lost.
// When a side holds material outside the body, the rest is first intersected with the body; the selected side is
// then rebuilt from what the rest leaves of the body. Intersecting the selected side with the body directly would
// keep paper-thin fins: the old pocket walls are part of its surface and lie exactly on the walls in the body.
// Material outside the body can only appear at the caps, and the caps bound the selected side: everything is worked
// out in a box around that side, so the large rest is never compared with the whole body. In a window the box also
// stays clear of the window sides, which the parts and the body share.
const HOLLOW_MIN = 1e-3; // mm³: smaller pieces outside the body are boolean noise along shared faces
function keepWithinBody(ctx, win) {
  if (!HOLLOW.check && !ctx.leaves) return;
  const body = rawM(ctx.body), ab = rawM(ctx.A).boundingBox();
  let lo = ab.min.map((v) => v - 1), hi = ab.max.map((v) => v + 1);
  if (win) { lo = lo.map((v, k) => Math.max(v, win.min[k] + 0.05)); hi = hi.map((v, k) => Math.min(v, win.max[k] - 0.05)); }
  if (hi.some((v, k) => v <= lo[k])) return;
  const box = W.Manifold.cube(hi.map((v, k) => v - lo[k]), false).translate(lo), bodyIn = body.intersect(box);
  const outside = (side) => {
    const mIn = rawM(ctx[side]).intersect(box), out = mIn.subtract(bodyIn);
    mIn.delete();
    const bad = out.decompose().reduce((n, q) => { const v = Math.abs(q.volume()); q.delete(); return n || v > HOLLOW_MIN; }, false);
    out.delete(); return bad;
  };
  const badA = outside('A'), badB = outside('B');
  if (badA || badB) {
    // outside the box everything is kept as it is
    const b = rawM(ctx.B).boundingBox(), bb = body.boundingBox(), lo2 = [0, 1, 2].map((k) => Math.min(b.min[k], bb.min[k], lo[k]) - 1), hi2 = [0, 1, 2].map((k) => Math.max(b.max[k], bb.max[k], hi[k]) + 1);
    const big = W.Manifold.cube(hi2.map((v, k) => v - lo2[k]), false).translate(lo2), ring = big.subtract(box);
    big.delete();
    const replace = (side, next) => { const cur = ctx[side]; if (cur instanceof Loc) { cur.m.delete(); cur.m = next; } else { cur.delete(); ctx[side] = next; } };
    if (badB) { const keep = bodyIn.add(ring); replace('B', rawM(ctx.B).intersect(keep)); keep.delete(); }
    // the selected side: the body inside the box minus the rest, intersected with the side itself so that its stub
    // keeps the play to its pocket
    const bIn = rawM(ctx.B).intersect(box), free = bodyIn.subtract(bIn), keep = free.add(ring);
    bIn.delete(); free.delete(); ring.delete();
    replace('A', rawM(ctx.A).intersect(keep)); keep.delete();
    // slivers both sides still claim along their shared faces stay with the selected side
    const aIn = rawM(ctx.A).intersect(box); replace('B', rawM(ctx.B).subtract(aIn)); aIn.delete();
  }
  box.delete(); bodyIn.delete();
}
// A cut with a stub takes out what the stub holds. A piece of the selected side that is not joined to any stub
// (a fold of the surface inside the line that lies wholly above the cap) would come out loose; it stays with the
// rest, which it was attached to along the cap
function looseBackToRest(ctx) {
  const holds = ctx.holds; ctx.holds = [];
  try {
    // only when every line of the cut has a stub: a piece of a line without one is held by nothing anyway
    if (!holds.length || ctx.unheld) return;
    const pcs = rawM(ctx.A).decompose();
    if (pcs.length < 2) { pcs.forEach((q) => q.delete()); return; }
    // in a window, a piece reaching the window sides may go on outside it
    const win = ctx.A instanceof Loc ? ctx.A.win : null;
    const atWin = (q) => { if (!win) return false; const b = q.boundingBox(); return [0, 1, 2].some((k) => b.min[k] <= win.min[k] + 1e-3 || b.max[k] >= win.max[k] - 1e-3); };
    const held = (q) => atWin(q) || holds.some((h) => { const x = q.intersect(h), v = x.isEmpty() ? 0 : x.volume(); x.delete(); return v > HOLLOW_MIN; });
    const keep = [], loose = [];
    for (const q of pcs) (Math.abs(q.volume()) <= HOLLOW_MIN || held(q) ? keep : loose).push(q);
    if (!loose.length || !keep.some((q) => Math.abs(q.volume()) > HOLLOW_MIN)) { pcs.forEach((q) => q.delete()); return; }
    const nextA = W.Manifold.compose(keep), back = W.Manifold.compose(loose), nextB = rawM(ctx.B).add(back);
    pcs.forEach((q) => q.delete()); back.delete();
    for (const [side, next] of [['A', nextA], ['B', nextB]]) { const cur = ctx[side]; if (cur instanceof Loc) { cur.m.delete(); cur.m = next; } else { cur.delete(); ctx[side] = next; } }
  } finally { holds.forEach((h) => h.delete()); }
}
// Inserts, pins and connectors of the given lines
function regionCapsMain(ctx, idxs) {
  const { plan, capOpts, conn } = ctx, T = plan.T;
  const note = (i, s) => ctx.notes.push({ ph: 1, i, s });
  // Insert prisms first: if no two pockets overlap, all cores are added to A and all pockets subtracted from B
  // in one boolean each instead of one per line (each boolean copies the whole model)
  const insPre = ctx.insPre || plan.caps.map((cap, i) => (idxs.includes(i) && capOpts[i] && capOpts[i].type === 'insert' ? insertGeom(T, plan, cap, capOpts[i]) : null));
  const boxes = idxs.map((i) => insPre[i]).filter(Boolean).map((g) => g.pr.pocket.m.boundingBox());
  const batch = boxes.length > 1 && boxes.every((a, i) => boxes.every((b, j) => j <= i || [0, 1, 2].some((k) => a.max[k] < b.min[k] - 0.1 || b.max[k] < a.min[k] - 0.1)));
  const cores = [], pockets = [];
  for (const i of idxs) {
    const cap = plan.caps[i];
    const o = capOpts[i] || { type: 'flat' };
    const cc = o.conn !== undefined ? o.conn : conn; // connectors of this line (or for all)
    let insC = null; const ins = () => insC || (insC = inscribed((cap.pf || cap).poly2)); // only needed for pins
    const N = mul((cap.pf || cap).normal, -1); // points out of the selected part A into B
    if (o.type === 'insert') {
      const r = insertCut(T, plan, cap, ctx.A, ctx.B, o, ctx.body, insPre[i], batch);
      if (o.sunkenNote && r.ok) note(i, o.sunkenNote);
      if (r.ok && batch) { cores.push(r.core); pockets.push(r.pocket); if (r.note) note(i, r.note.replace('#', i + 1)); }
      else if (r.ok) { ctx.A.delete(); ctx.B.delete(); ctx.A = r.A; ctx.B = r.B; if (r.note) note(i, r.note.replace('#', i + 1)); }
      else note(i, tl('Einsatz {i}: {why} Die Fläche bleibt flach.', { i: i + 1, why: r.note }));
    } else if (!cap.simple && (o.type === 'plug' || (cc && cc.count > 0))) {
      note(i, tl('Trennlinie {i} ist so stark gewellt, dass keine saubere Schnittfläche möglich ist. Zapfen und Verbinder wurden dort weggelassen. Besser die Auswahl mit dem Pinsel glätten oder an dieser Stelle die Ebene verwenden.', { i: i + 1 }));
    } else if (o.type === 'plug') {
      let A = ctx.A, B = ctx.B; const body = ctx.body;
      const tan = Math.tan((o.taper * Math.PI) / 180);
      let done = false, clashed = false;
      // Pin axis: normal of the cut face; if the mean plane of the line deviates clearly, try that too
      const axes = [N];
      if (dot(cap.normal, (cap.pf || cap).normal) < 0.985) axes.push(mul(cap.normal, -1));
      if (cap.massDir && axes.every((a) => dot(a, cap.massDir) < 0.985)) axes.push(cap.massDir);
      outer: for (const sc of [1, 0.8, 0.6, 0.45]) for (const ax of axes) {
        const r0 = ins().radius * o.size * sc;
        const h = o.height * (sc < 1 ? Math.max(0.6, sc) : 1);
        if (r0 < 1) break outer;
        const r1 = Math.max(r0 * 0.25, r0 - h * tan);
        const base = liftToCap(T, plan, cap, ins().center);
        // Curved cut face: anchor the pin deep enough to sit in A everywhere, and make the hole cover the whole
        // pin so B is never in the way
        const below = capRelief(T, plan, cap, ins().center, r0 + o.tol + 0.5, ax, base) + 1;
        const wall = o.wall ?? 1.2;
        const test = frustum(base, ax, r0 + o.tol + wall, r1 + o.tol + wall, h + o.tol + wall, 0);
        // Pin including wall must lie inside the model (the cap is not perfectly flat, so test against the whole
        // model)
        const vi = body.intersect(test); let ok = vi.volume() >= test.volume() * 0.985; vi.delete(); test.delete();
        if (!ok) continue;
        let plug = frustum(base, ax, r0, r1, h, below);
        let sock = frustum(base, ax, r0 + o.tol, r1 + o.tol, h + o.tol, below + o.tol);
        if (o.key) { // keyed: one side flattened (D shape), hole to match
          const kp = keyBlock(base, ax, 0.6 * r0, r0, h, below), p2 = plug.subtract(kp); plug.delete(); kp.delete(); plug = p2;
          const ks = keyBlock(base, ax, 0.6 * r0 + o.tol, r0 + o.tol, h + o.tol, below + o.tol), s2 = sock.subtract(ks); sock.delete(); ks.delete(); sock = s2;
        }
        // B must have enough material above the base point for the hole
        const sockTop = frustum(base, ax, r0 + o.tol, r1 + o.tol, h + o.tol, 0.01);
        const vb = B.intersect(sockTop); ok = vb.volume() >= sockTop.volume() * 0.7; vb.delete(); sockTop.delete();
        if (!ok) { plug.delete(); sock.delete(); continue; }
        const A2 = A.add(plug), B2 = B.subtract(sock);
        // Check: the pin must not collide with B and must be attached to A
        const pv = plug.volume();
        const cI = B2.intersect(plug), clash = cI.volume(); cI.delete();
        const aI = A.intersect(plug), attach = aI.volume(); aI.delete();
        plug.delete(); sock.delete();
        if (clash > 0.01 * pv || attach < 0.03 * pv) { A2.delete(); B2.delete(); clashed = true; continue; }
        A.delete(); B.delete();
        A = A2; B = B2; done = true;
        if (sc < 1) note(i, tl('Steckzapfen {i} wurde verkleinert, damit genug Wand bleibt.', { i: i + 1 }));
        break outer;
      }
      ctx.A = A; ctx.B = B;
      if (!done) note(i, clashed
        ? tl('Steckzapfen {i} wurde weggelassen: Die Schnittfläche ist dort zu stark gewölbt, ein passendes Loch ließ sich nicht sicher bauen. Die Fläche bleibt flach.', { i: i + 1 })
        : tl('Steckzapfen {i} passt nicht, die Schnittfläche ist zu klein oder zu dünn.', { i: i + 1 }));
    } else if (cc && cc.count > 0) {
      const conn = cc;
      const pins = findCapPins(ctx.body, T, plan, cap, ins(), conn);
      if (pins.length) {
        const r = applyConnectorsExt(ctx.A, ctx.B, pins, conn);
        ctx.A = r.A; ctx.B = r.B; ctx.pinsTotal += pins.length;
        if (r.clashes) note(i, tl('Schnitt {i}: Mindestens ein Verbinder passt nicht sauber ins Gegenloch (Fläche zu stark gewölbt). Bitte vor dem Druck prüfen oder dort einen flachen Schnitt verwenden.', { i: i + 1 }));
        if (r.dowel) { if (ctx.dowelProto) r.dowel.delete(); else ctx.dowelProto = r.dowel; }
      }
      if (pins.length < conn.count) note(i, conn.mode === 'magnet' && !conn.pins
        ? tl('Schnitt {i}: nur {k} von {n} Magneten gesetzt. Magnete brauchen eine ebene Auflage, die Schnittfläche ist dort zu gewölbt oder zu klein. Für Magnete besser einen ebenen Schnitt (Ebene oder Engstelle) oder hier Dübel verwenden.', { i: i + 1, k: pins.length, n: conn.count })
        : tl('Schnitt {i}: nur {k} von {n} Verbindern passten.', { i: i + 1, k: pins.length, n: conn.count }));
    }
    if (insC) insC.free();
  }
  if (cores.length) {
    const cu = W.Manifold.union(cores), pu = W.Manifold.union(pockets); cores.forEach((x) => x.delete()); pockets.forEach((x) => x.delete());
    const A2 = ctx.A.add(cu), B2 = ctx.B.subtract(pu); cu.delete(); pu.delete(); ctx.A.delete(); ctx.B.delete(); ctx.A = A2; ctx.B = B2;
  }
}

// ---------- Local booleans ----------
// A part as the small piece inside a box (a Manifold) plus everything outside it, which no boolean touches. Every
// tool must lie inside the box; otherwise the local path gives up (LocalMiss) and the full path runs instead.
class Loc {
  constructor(m, win, volOff) { this.m = m; this.win = win; this.volOff = volOff; }
  chk(x) {
    const b = x.boundingBox(); if (!(b.max[0] >= b.min[0])) return;
    for (let k = 0; k < 3; k++) if (b.min[k] < this.win.min[k] || b.max[k] > this.win.max[k]) throw new LocalMiss('tool outside box');
  }
  add(x) { this.chk(x); return new Loc(this.m.add(x), this.win, this.volOff); }
  subtract(x) { this.chk(x); return new Loc(this.m.subtract(x), this.win, this.volOff); }
  intersect(x) { this.chk(x); return this.m.intersect(x); }
  volume() { return this.m.volume() + this.volOff; }
  delete() { this.m.delete(); }
}
// The working mesh as a body for checks (walls, stub material): clipped to the box only when first needed
class LazyLoc {
  constructor(make) { this.make = make; this.l = null; }
  get m() { if (!this.l) this.l = this.make(); return this.l.m; }
  intersect(x) { if (!this.l) this.l = this.make(); return this.l.intersect(x); }
  delete() { if (this.l) this.l.delete(); }
}
const rawM = (x) => (x instanceof Loc || x instanceof LazyLoc ? x.m : x);
const bbUnion = (a, b) => (a ? { min: [0, 1, 2].map((k) => Math.min(a.min[k], b.min[k])), max: [0, 1, 2].map((k) => Math.max(a.max[k], b.max[k])) } : { min: b.min.slice(), max: b.max.slice() });
const bbGrow = (b, d) => ({ min: b.min.map((x) => x - d), max: b.max.map((x) => x + d) });
const bbHit = (a, b) => [0, 1, 2].every((k) => a.min[k] <= b.max[k] && b.min[k] <= a.max[k]);
function localRegionCut(body, plan, capOpts, conn, ab) {
  const T = plan.T;
  if (conn && conn.count > 0) throw new LocalMiss('connectors');
  if (capOpts.some((o) => o && (o.type === 'plug' || (o.conn && o.conn.count > 0)))) throw new LocalMiss('pins');
  // Loops that touch each other in a vertex give pinched parts: leave those to the full path
  const seen = new Set();
  for (const c of plan.caps) for (const v of c.loop) { if (seen.has(v)) throw new LocalMiss('pinch'); seen.add(v); }
  checkCapsClosed(ab.a, plan); checkCapsClosed(ab.b, plan);
  // Tools of each line: their bounding boxes decide the boxes
  const PV = (v) => v < plan.extra.base ? [T.pos[v * 3], T.pos[v * 3 + 1], T.pos[v * 3 + 2]] : plan.extra.list[v - plan.extra.base];
  const insPre = plan.caps.map((cap, i) => (capOpts[i] && capOpts[i].type === 'insert' ? insertGeom(T, plan, cap, capOpts[i]) : null));
  const wins = [];
  // Spots where the cap over a line leaves the model: trimmed to the model after the windows (see trimToBody)
  const trims = [];
  plan.caps.forEach((cap, i) => {
    if (capOpts[i] && capOpts[i].type === 'insert') return;
    // a line with a stub gets a window below, where a model cut before is kept within its body anyway
    if (HOLLOW.check && cap.flush) return;
    const out = capOutsideBody(plan, withoutFlush(cap));
    if (out) for (const b of out.boxes) trims.push(bbGrow(b, Math.max(1, 2 * out.depth)));
  });
  try {
    plan.caps.forEach((cap, i) => {
      const o = capOpts[i] || { type: 'flat' };
      let tb = null;
      if (o.type === 'insert') tb = insPre[i].pr.pocket.m.boundingBox();
      else if (cap.flush) {
        const S = cap.flush;
        if (S.sunk) { const C = stubSolid(S, 0, null, true); if (C) { tb = C.boundingBox(); C.delete(); } }
        else { const { L, U } = supportSolids(S); tb = bbUnion(L.boundingBox(), U.boundingBox()); L.delete(); U.delete(); }
      } else return;
      for (const t of cap.tris) for (const v of t) { const p = PV(v); tb = bbUnion(tb, { min: p, max: p }); }
      const d = Math.max(tb.max[0] - tb.min[0], tb.max[1] - tb.min[1], tb.max[2] - tb.min[2]);
      const pad = Math.max(0.5, 0.05 * d);
      wins.push({ tool: bbGrow(tb, pad * 0.5), box: bbGrow(tb, pad), caps: [i] });
    });
    // merge boxes that touch
    for (let again = true; again;) {
      again = false;
      for (let i = 0; i < wins.length && !again; i++) for (let j = i + 1; j < wins.length; j++) {
        if (!bbHit(bbGrow(wins[i].box, 0.5), wins[j].box)) continue;
        wins[i] = { tool: bbUnion(wins[i].tool, wins[j].tool), box: bbUnion(wins[i].box, wins[j].box), caps: [...wins[i].caps, ...wins[j].caps].sort((a, b) => a - b) };
        wins.splice(j, 1); again = true; break;
      }
    }
    const notes = []; let stubs = 0;
    const finish = (mesh) => new MeshArrays(mesh.pos, mesh.tri);
    if (!wins.length) {
      // No boolean at all: the parts are exactly the faces of each side plus the cap
      const t = trimToBody(ab.a, ab.b, trims, T);
      const Bs = splitLooseArrays(t.B), A2 = dropSliversArrays(t.A);
      return { parts: [finish(dropCrumbs(Bs[0])), finish(dropCrumbs(A2)), ...Bs.slice(1).map((x) => finish(dropCrumbs(x)))], dowel: null, pinsTotal: 0, notes: [], restPieces: Bs.length };
    }
    const volA0 = meshVolume(ab.a.pos, ab.a.tri), volB0 = meshVolume(ab.b.pos, ab.b.tri);
    const bodyArr = body instanceof W.Manifold ? arraysOf(body) : body.getMesh ? arraysOf(body) : body;
    let curA = { pos: ab.a.pos, tri: ab.a.tri }, curB = { pos: ab.b.pos, tri: ab.b.tri }, curBody = { pos: bodyArr.pos, tri: bodyArr.tri };
    const piecesA = [], piecesB = [];
    for (const w of wins) {
      // A surface folding through itself right at a box side makes that box unusable: try slightly larger ones,
      // as long as they stay clear of the other windows
      let cA = null, cB = null;
      for (const g of [0, 0.7, 1.9, 3.7]) {
        const bx = g ? bbGrow(w.box, g) : w.box;
        if (g && wins.some((o) => o !== w && bbHit(bbGrow(bx, 0.5), o.box))) break;
        try { cA = clipToBox(curA.pos, curA.tri, bx, ab.a); cB = clipToBox(curB.pos, curB.tri, bx, ab.b); w.box = bx; break; }
        catch (e) { if (!(e instanceof LocalMiss)) throw e; cA = cB = null; }
      }
      if (!cA) throw new LocalMiss('no clean box');
      // the box sides only ever move outwards to keep clear of vertices, so tools inside the planned box are inside
      const inner = bbGrow(w.box, -1e-3);
      const mk = (c) => { if (!c.near.tri.length) return null; let m; try { m = new W.Manifold(new W.Mesh({ numProp: 3, vertProperties: c.near.pos, triVerts: c.near.tri })); } catch (e) { throw new LocalMiss('near ' + (e.code || e.message)); } return m; };
      const mA = mk(cA), mB = mk(cB);
      if (!mA || !mB) { if (mA) mA.delete(); if (mB) mB.delete(); throw new LocalMiss('empty near'); }
      const curBodyNow = curBody;
      const bodyL = new LazyLoc(() => { const cb = clipToBox(curBodyNow.pos, curBodyNow.tri, w.box, bodyArr); const m = mk(cb); if (!m) throw new LocalMiss('empty body'); return new Loc(m, inner, 0); });
      const ctx = { A: new Loc(mA, inner, volA0 - mA.volume()), B: new Loc(mB, inner, volB0 - mB.volume()), body: bodyL, T, plan, capOpts, conn, notes, pinsTotal: 0, dowelProto: null, insPre, stubs: 0, holds: [] };
      try {
        regionCapsFlush(ctx, w.caps);
        regionCapsMain(ctx, w.caps);
        keepWithinBody(ctx, inner);
        looseBackToRest(ctx);
        stubs += ctx.stubs;
        piecesA.push({ clip: cA, mesh: ctx.A.m.getMesh() }); piecesB.push({ clip: cB, mesh: ctx.B.m.getMesh() });
      } finally { ctx.A.delete(); ctx.B.delete(); bodyL.delete(); ctx.holds.forEach((h) => h.delete()); }
      curA = { pos: cA.pos, tri: cA.outer }; curB = { pos: cB.pos, tri: cB.outer };
    }
    const { A, B } = trimToBody(stitch(curA.pos, curA.tri, piecesA), stitch(curB.pos, curB.tri, piecesB), trims, T);
    const Bs = splitLooseArrays(B), A2 = dropSliversArrays(A);
    return { parts: [finish(dropCrumbs(Bs[0])), finish(dropCrumbs(A2)), ...Bs.slice(1).map((x) => finish(dropCrumbs(x)))], dowel: null, pinsTotal: 0, notes: sortNotes(notes), stubs, restPieces: Bs.length };
  } finally { insPre.forEach((g) => { if (g) { try { g.pr.ins.m.delete(); } catch (e) { /* already freed by insertCut */ } try { g.pr.pocket.m.delete(); } catch (e) { /* already freed */ } } }); }
}
// Boxes closer than this (mm) are trimmed together: every box costs a pass over the whole meshes
const TRIM_JOIN = 4;
// Number of separate bodies of a closed mesh, crumbs under 0.1 mm³ (boolean noise along shared faces) not counted
function pieceCount(M) { const m = manifoldFromMesh(M), pcs = m.decompose(); const n = pcs.filter((q) => Math.abs(q.volume()) > 0.1).length; pcs.forEach((q) => q.delete()); m.delete(); return n; }
// Both sides trimmed to the model in small boxes around the given spots (where a cap leaves the model). The model
// is the faces of both sides together, exactly the surface the parts are made of. Outside the boxes nothing changes.
function trimToBody(A, B, boxes, T) {
  const merged = [];
  for (const b of boxes) {
    let m = b;
    for (let again = true; again;) {
      again = false;
      for (let i = merged.length - 1; i >= 0; i--) if (bbHit(bbGrow(merged[i], TRIM_JOIN), m)) { m = bbUnion(merged[i], m); merged.splice(i, 1); again = true; }
    }
    merged.push(m);
  }
  const body = { pos: T.pos, tri: T.tri };
  let nA = 0;
  const mk = (c) => { if (!c.near.tri.length) return null; try { return new W.Manifold(new W.Mesh({ numProp: 3, vertProperties: c.near.pos, triVerts: c.near.tri })); } catch (e) { throw new LocalMiss('trim ' + (e.code || e.message)); } };
  for (const box0 of merged) {
    // a surface folding through itself at a box side makes that box unusable: try larger ones
    let done = false, why = '';
    for (const g of [0, 0.7, 1.9, 3.7]) {
      const box = g ? bbGrow(box0, g) : box0;
      let cA, cB, cb, mA = null, mB = null, mBody = null;
      try { cA = clipToBox(A.pos, A.tri, box, A); cB = clipToBox(B.pos, B.tri, box, B); cb = clipToBox(body.pos, body.tri, box, body); mA = mk(cA); mB = mk(cB); mBody = mk(cb); }
      catch (e) { [mA, mB, mBody].forEach((x) => x && x.delete()); if (!(e instanceof LocalMiss)) throw e; why = e.message; continue; }
      const inner = bbGrow(box, -1e-3);
      if (!mA || !mB || !mBody) { [mA, mB, mBody].forEach((x) => x && x.delete()); done = true; break; }
      const ctx = { A: new Loc(mA, inner, 0), B: new Loc(mB, inner, 0), body: new Loc(mBody, inner, 0), leaves: true };
      try {
        keepWithinBody(ctx, inner);
        const A2 = stitch(cA.pos, cA.outer, [{ clip: cA, mesh: ctx.A.m.getMesh() }]), B2 = stitch(cB.pos, cB.outer, [{ clip: cB, mesh: ctx.B.m.getMesh() }]);
        // a trim that cuts a strip of the selected side off (an overhang the cap bridged, e.g. an eyelid) is left out:
        // the strip belongs to the selection and would come out loose
        const n2 = pieceCount(A2); if (!nA) nA = pieceCount(A);
        if (n2 <= nA) { A = A2; B = B2; nA = n2; }
        done = true;
      } catch (e) { if (!(e instanceof LocalMiss)) throw e; why = e.message; }
      finally { ctx.A.delete(); ctx.B.delete(); ctx.body.delete(); }
      if (done) break;
    }
    if (!done) throw new LocalMiss('trim: ' + why);
  }
  return { A, B };
}
// The face arrays of one side must close up along the cap (every edge at a cap vertex meets exactly one opposite
// edge), as the Manifold built from them would require. The rest of the faces comes from a closed mesh.
function checkCapsClosed(arr, plan) {
  const nV = arr.pos.length / 3, mark = new Uint8Array(nV);
  if (nV >= 4194304) throw new LocalMiss('too many vertices for the key');
  // faceArrays puts the cap triangles last: mark their vertices
  let nCap = 0; for (const c of plan.caps) nCap += c.tris.length;
  const tri = arr.tri, nT = tri.length / 3;
  for (let t = nT - nCap; t < nT; t++) for (let k = 0; k < 3; k++) mark[tri[t * 3 + k]] = 1;
  const he = new Map();
  for (let t = 0; t < nT; t++) {
    const a = tri[t * 3], b = tri[t * 3 + 1], c = tri[t * 3 + 2];
    if (!(mark[a] | mark[b] | mark[c])) continue;
    for (const [p, q] of [[a, b], [b, c], [c, a]]) { if (!(mark[p] | mark[q])) continue; const k = p * 4194304 + q; if (he.has(k)) throw new LocalMiss('cap edge twice'); he.set(k, 1); }
  }
  for (const k of he.keys()) { const p = Math.floor(k / 4194304), q = k - p * 4194304; if (!he.has(q * 4194304 + p)) throw new LocalMiss('cap open'); }
}
// Array versions of splitLoose and dropSlivers (same rules), pieces found by shared vertices
function piecesOf(mesh) {
  const nV = mesh.pos.length / 3, { lab, n } = meshPieces(mesh.tri, nV);
  const P = Array.from({ length: n }, () => ({ v: 0, tris: [], min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }));
  const p = mesh.pos, tri = mesh.tri;
  for (let t = 0; t < lab.length; t++) {
    const q = P[lab[t]]; q.tris.push(t);
    const a = tri[t * 3] * 3, b = tri[t * 3 + 1] * 3, c = tri[t * 3 + 2] * 3;
    q.v += (p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])) / 6;
    for (const o of [a, b, c]) for (let k = 0; k < 3; k++) { const x = p[o + k]; if (x < q.min[k]) q.min[k] = x; if (x > q.max[k]) q.max[k] = x; }
  }
  return P;
}
function subMesh(mesh, triLists) {
  const map = new Int32Array(mesh.pos.length / 3).fill(-1); let nv = 0, n = 0;
  for (const L of triLists) n += L.length;
  const tri = new Uint32Array(n * 3), pos = new Float32Array(Math.min(mesh.pos.length, n * 9)); let o = 0;
  for (const L of triLists) for (const t of L) for (let k = 0; k < 3; k++) {
    const v = mesh.tri[t * 3 + k]; let r = map[v];
    if (r < 0) { r = map[v] = nv++; pos[r * 3] = mesh.pos[v * 3]; pos[r * 3 + 1] = mesh.pos[v * 3 + 1]; pos[r * 3 + 2] = mesh.pos[v * 3 + 2]; }
    tri[o++] = r;
  }
  return { pos: pos.slice(0, nv * 3), tri };
}
// Zero-volume crumbs: a shell can hang on the rest of a part through a neck narrower than the solid kernel's
// merge tolerance. The mesh looks like one piece, the kernel splits it into the part and 0 mm³ bodies, which
// then show up in the next boolean or export. Only meshes that hold such tiny triangle edges are checked, the
// check builds the solid once. Crumbs go, pieces of real volume stay (the mesh is then left as it is).
const NECK_EDGE = 1e-5;
function hasNeck(mesh) {
  const p = mesh.pos, tri = mesh.tri, lim = NECK_EDGE * NECK_EDGE;
  for (let t = 0; t < tri.length; t += 3) for (let k = 0; k < 3; k++) {
    const u = tri[t + k] * 3, v = tri[t + (k + 1) % 3] * 3, dx = p[u] - p[v], dy = p[u + 1] - p[v + 1], dz = p[u + 2] - p[v + 2];
    if (dx * dx + dy * dy + dz * dz < lim) return true;
  }
  return false;
}
function dropCrumbs(mesh) {
  if (!hasNeck(mesh)) return mesh;
  let m = null, pcs = [];
  try {
    m = manifoldFromMesh(mesh); pcs = m.decompose();
    if (pcs.length < 2) return mesh;
    const vols = pcs.map((q) => q.volume()), tot = vols.reduce((a, b) => a + Math.max(0, b), 0);
    const keep = pcs.filter((q, i) => vols[i] > Math.max(1e-3, tot * 1e-4));
    if (keep.length !== 1) return mesh;
    const r = arraysOf(keep[0]);
    return { pos: Float32Array.from(r.pos), tri: Uint32Array.from(r.tri) };
  } catch (e) { return mesh; } finally { pcs.forEach((q) => q.delete()); if (m) m.delete(); }
}
function splitLooseArrays(M) {
  const pcs = piecesOf(M);
  if (pcs.length < 2) return [M];
  const tot = pcs.reduce((s, x) => s + x.v, 0);
  const all = pcs.slice().sort((a, b) => b.v - a.v);
  const keep = all.filter((x) => x.v > Math.max(1e-3, tot * 1e-4));
  if (!keep.length) return [M];
  const groups = [];
  for (const x of keep) {
    const host = x.v < 0.01 * tot ? groups[0] : groups.find((g) => [0, 1, 2].every((k) => x.min[k] >= g.b.min[k] - 1e-3 && x.max[k] <= g.b.max[k] + 1e-3));
    if (host) host.ms.push(x.tris); else groups.push({ ms: [x.tris], b: { min: x.min, max: x.max } });
  }
  if (groups.length === 1 && keep.length === pcs.length) return [M];
  return groups.map((g) => subMesh(M, g.ms));
}
function dropSliversArrays(M) {
  const pcs = piecesOf(M);
  if (pcs.length < 2) return M;
  const tot = pcs.reduce((s, x) => s + x.v, 0);
  const keep = pcs.filter((x) => x.v > Math.max(1e-3, tot * 1e-4));
  if (!keep.length || keep.length === pcs.length) return M;
  return subMesh(M, keep.map((x) => x.tris));
}

// Split a part into its separate solid pieces. Slivers without volume are dropped (as dropSlivers), small
// pieces (under 1 % of the volume) and pieces that lie within the bounding box of a larger one (possibly
// nested inside it) stay with that larger piece. Returns the pieces, largest first.
export function splitLoose(M) {
  const pcs = M.decompose();
  if (pcs.length < 2) { pcs.forEach((x) => x.delete()); return [M]; }
  const tot = M.volume();
  const all = pcs.map((m) => ({ m, v: m.volume() })).sort((a, b) => b.v - a.v);
  const keep = all.filter((x) => x.v > Math.max(1e-3, tot * 1e-4));
  all.forEach((x) => { if (!keep.includes(x)) x.m.delete(); });
  if (!keep.length) { keep.forEach((x) => x.m.delete()); return [M]; }
  const groups = [];
  for (const x of keep) {
    const b = x.m.boundingBox();
    const host = x.v < 0.01 * tot ? groups[0] : groups.find((g) => [0, 1, 2].every((k) => b.min[k] >= g.b.min[k] - 1e-3 && b.max[k] <= g.b.max[k] + 1e-3));
    if (host) host.ms.push(x.m); else groups.push({ ms: [x.m], b });
  }
  if (groups.length === 1 && keep.length === pcs.length) { keep.forEach((x) => x.m.delete()); return [M]; }
  M.delete();
  return groups.map((g) => { if (g.ms.length === 1) return g.ms[0]; const c = W.Manifold.compose(g.ms); g.ms.forEach((x) => x.delete()); return c; });
}

// Insert cut: instead of a thin slice, the selected region is cut out of the model as a piece with adjustable
// depth. The pocket in the rest is larger by the clearance. Angled walls (angle > 0) narrow towards the inside,
// so the insert is easy to fit. The wall is built from thin layers (at most 0.15 mm high, finer than a print
// layer).
// Prism frame: outline in the mean plane of the separation line, z points into the model (from A to B).
export function insertPrisms(cap, o, zTop) {
  const F = cap.pf || cap;
  const N = mul(F.normal, -1), u = F.basis.u, v = cross(N, u), c = F.center;
  // Outline in the frame (u, v): v may be mirrored relative to the plane, so recompute it
  const P = F.poly2.map(([a, b]) => { const p = add(c, add(mul(F.basis.u, a), mul(F.basis.v, b))); const d = sub(p, c); return [dot(d, u), dot(d, v)]; });
  const tanA = Math.tan(((o.angle || 0) * Math.PI) / 180);
  const depth = Math.max(0.2, o.depth || 2), tol = Math.max(0, o.tol || 0);
  const frame = [u[0], u[1], u[2], 0, v[0], v[1], v[2], 0, N[0], N[1], N[2], 0, c[0], c[1], c[2], 1];
  const build = (grow, dTot) => {
    if (tanA > 0) { try { const r = steppedPrism(P, grow, dTot, zTop, tanA, frame); if (r) return r; } catch (e) { /* fall back to the union of layers */ } }
    const base = W.CrossSection.ofPolygons([P], 'NonZero');
    const parts = [];
    let reached = 0;
    // above the plane (up to the surface of the selection): straight wall
    { const cs = grow ? base.offset(grow, 'Round', 2, 24) : base; parts.push(cs.extrude(zTop + 0.05).translate([0, 0, -zTop - 0.05])); if (cs !== base) cs.delete(); }
    const K = tanA > 0 ? Math.max(1, Math.ceil(dTot / 0.15)) : 1, h = dTot / K;
    for (let k = 0; k < K; k++) {
      const z0 = k * h, inset = grow - (z0 + h) * tanA; // narrowest spot per layer (at the bottom), so the insert never protrudes
      const cs = Math.abs(inset) > 1e-9 ? base.offset(inset, 'Round', 2, 24) : base;
      if (cs.isEmpty()) { if (cs !== base) cs.delete(); break; }
      parts.push(cs.extrude(h + 0.01).translate([0, 0, z0 - 0.005]));
      if (cs !== base) cs.delete();
      reached = z0 + h;
    }
    base.delete();
    const u0 = W.Manifold.union(parts); parts.forEach((x) => x.delete());
    const m = u0.transform(frame); u0.delete();
    return { m, reached };
  };
  const ins = build(0, depth), pocket = build(tol, depth + tol);
  return { ins, pocket, depth, N, c };
}
// The same stepped prism as the union of layers in insertPrisms, but written directly as one closed mesh:
// side walls per layer, a ring-shaped step face between consecutive layers (the next layer is strictly inside),
// top and bottom face. Much faster than a boolean union of many layers on detailed outlines. Returns null if the
// mesh is not a valid solid, then the caller builds the union.
function steppedPrism(P, grow, dTot, zTop, tanA, frame) {
  // Dense outlines from fine meshes: drop points that deviate less than 5 µm (far below print resolution); every
  // layer offset and step face gets correspondingly smaller
  const b0 = W.CrossSection.ofPolygons([P], 'NonZero'), base = b0.simplify(0.005); b0.delete();
  const K = Math.max(1, Math.ceil(dTot / 0.15)), h = dTot / K;
  const layers = []; // { polys, za, zb }
  const top = grow ? base.offset(grow, 'Round', 2, 24) : base;
  layers.push({ polys: top.toPolygons(), za: -zTop - 0.05, zb: 0 }); if (top !== base) top.delete();
  let reached = 0;
  for (let k = 0; k < K; k++) {
    const inset = grow - (k + 1) * h * tanA;
    const cs = Math.abs(inset) > 1e-9 ? base.offset(inset, 'Round', 2, 24) : base;
    const empty = cs.isEmpty(), polys = empty ? null : cs.toPolygons(); if (cs !== base) cs.delete();
    if (empty || !polys.length) break;
    layers.push({ polys, za: k * h, zb: (k + 1) * h }); reached = (k + 1) * h;
  }
  base.delete();
  const pos = [], tri = [];
  // Two vertex rings per layer (at za and zb); index of the first vertex of each polygon
  for (const L of layers) {
    L.ia = []; L.ib = [];
    for (const poly of L.polys) { L.ia.push(pos.length / 3); for (const q of poly) pos.push(q[0], q[1], L.za); }
    for (const poly of L.polys) { L.ib.push(pos.length / 3); for (const q of poly) pos.push(q[0], q[1], L.zb); }
    L.polys.forEach((poly, j) => { const n = poly.length, a = L.ia[j], b = L.ib[j]; for (let i = 0; i < n; i++) { const i1 = (i + 1) % n; tri.push(a + i, a + i1, b + i1, a + i, b + i1, b + i); } });
  }
  // Maps triangulation indices (concatenated polygon points) to vertex indices
  const face = (groups, flip) => {
    const polys = [], idx = [];
    for (const [L, which, rev] of groups) L.polys.forEach((poly, j) => { const s0 = (which === 'a' ? L.ia : L.ib)[j]; const ord = poly.map((q, i) => i); if (rev) ord.reverse(); polys.push(ord.map((i) => poly[i])); for (const i of ord) idx.push(s0 + i); });
    const t = W.triangulate(polys, 1e-6);
    for (const [x, y, z] of t) { if (flip) tri.push(idx[x], idx[z], idx[y]); else tri.push(idx[x], idx[y], idx[z]); }
  };
  face([[layers[0], 'a', false]], true); // facing out of the model (-z)
  for (let j = 0; j + 1 < layers.length; j++) face([[layers[j], 'b', false], [layers[j + 1], 'a', true]], false);
  face([[layers[layers.length - 1], 'b', false]], false);
  const mesh = new W.Mesh({ numProp: 3, vertProperties: Float32Array.from(pos), triVerts: Uint32Array.from(tri) });
  const m0 = new W.Manifold(mesh);
  if (m0.status() !== 'NoError' || m0.isEmpty()) { m0.delete(); return null; }
  const m = m0.transform(frame); m0.delete();
  return { m, reached };
}
// Pocket outline for the preview: rim at the bottom (depth) in world coordinates
export function insertOutline(cap, o) {
  const F = cap.pf || cap;
  const N = mul(F.normal, -1), u = F.basis.u, v = cross(N, u), c = F.center;
  const P = F.poly2.map(([a, b]) => { const p = add(c, add(mul(F.basis.u, a), mul(F.basis.v, b))); const d = sub(p, c); return [dot(d, u), dot(d, v)]; });
  const depth = Math.max(0.2, o.depth || 2), inset = -depth * Math.tan(((o.angle || 0) * Math.PI) / 180);
  const base = W.CrossSection.ofPolygons([P], 'NonZero');
  const cs = Math.abs(inset) > 1e-9 ? base.offset(inset, 'Round', 2, 24) : base;
  const polys = cs.toPolygons(); if (cs !== base) cs.delete(); base.delete();
  return polys.map((poly) => poly.map(([x, y]) => add(c, add(add(mul(u, x), mul(v, y)), mul(N, depth)))));
}
function insertGeom(T, plan, cap, o) {
  const { zTop, zLow } = insertHeights(T, plan, cap, o);
  // For a sunken selection the prism also has to reach above every selected point: the cut part is taken from
  // the body there, not from the closed selection
  const pr = insertPrisms(cap, o, o.sunken ? Math.max(zTop, o.sunken.zSel) : zTop);
  pr.ins.m = refineTool(pr.ins.m, 2, 0.2); pr.pocket.m = refineTool(pr.pocket.m, 2, 0.2);
  return { pr, zLow, sunken: !!o.sunken };
}
// Height of the selection above the mean plane of the line (zTop) and its lowest point within the outline (zLow)
export function insertHeights(T, plan, cap, o) {
  const F = cap.pf || cap;
  // How far does the top surface protrude beyond the mean plane (towards A)?
  const Pp = (v) => (v < plan.extra.base ? [T.pos[v * 3], T.pos[v * 3 + 1], T.pos[v * 3 + 2]] : plan.extra.list[v - plan.extra.base]);
  let zTop = 0; for (const t of cap.tris) for (const v of t) zTop = Math.max(zTop, dot(sub(Pp(v), F.center), F.normal));
  // Lowest point of the selected surface within the outline (below the mean plane for a sunken selection)
  const rOut = Math.max(...F.poly2.map((q) => Math.hypot(q[0], q[1])));
  let zLow = 0;
  for (let f = 0; f < T.nT; f++) {
    if (!plan.lab[f]) continue;
    const d = sub([T.cen[f * 3], T.cen[f * 3 + 1], T.cen[f * 3 + 2]], F.center), z = dot(d, F.normal);
    if (z < zLow && z > -(o.depth || 2) && dot(d, d) - z * z < rOut * rOut) zLow = z;
  }
  return { zTop, zLow };
}
// If part of the pocket below the separation line lies outside the model, it breaks out there (checked on the
// working mesh, which is fast). Where the line dips below its mean plane (a sunken selection), the space down to
// its lowest point is open anyway and not counted. Pieces outside the model that touch the selected surface itself
// are not counted either: they are the open hollow of a sunken selection (for example an eye socket emptied by an
// earlier cut), not a wall that is too thin.
function insertBreakout(pr, zLow, body, onSel) {
  try {
    const below = pr.pocket.m.trimByPlane(pr.N, dot(pr.N, pr.c) - zLow + 0.05);
    const vp = below.volume(), lim = Math.max(0.05, 0.01 * vp);
    const out = below.subtract(rawM(body)); below.delete();
    let pieces = [out];
    if (onSel && out.volume() > lim) { pieces = out.decompose().filter((m) => { if (!touchesSel(m, onSel)) return true; m.delete(); return false; }); out.delete(); }
    const vo = pieces.reduce((s, m) => s + m.volume(), 0);
    // Depth at which the breakout starts (nearest bounding box corner of a piece), minus about 1 mm of wall
    let dMax = -1;
    if (vo > lim) {
      let d0 = Infinity;
      for (const m of pieces) { const bb = m.boundingBox(); for (let k = 0; k < 8; k++) d0 = Math.min(d0, dot(pr.N, sub([(k & 1 ? bb.max : bb.min)[0], (k & 2 ? bb.max : bb.min)[1], (k & 4 ? bb.max : bb.min)[2]], pr.c))); }
      dMax = Math.floor((d0 - 1) * 2) / 2;
    }
    pieces.forEach((m) => m.delete());
    if (vo > lim) return tl('Einsatz #: Die Tasche bricht nach außen durch (etwa {v} mm³ liegen außerhalb des Modells), die Wand ist dort zu dünn.', { v: fmt1(vo) }) + (dMax >= 0.5 && dMax < pr.depth ? ' ' + tl('Hier geht höchstens etwa {d} mm Tiefe.', { d: fmt1(dMax) }) : '') + ' ' + tl('Geringere Tiefe wählen oder die Teile prüfen.');
  } catch (e) { /* the check is only a hint */ }
  return '';
}
// Selected triangles around the pocket in a hash grid; returns a test "lies point p on the selected surface"
// (within eps, which covers the deviation of the working mesh from the original)
function selectedSurface(T, plan, pr, reach) {
  const cell = 2, eps = 0.5, grid = new Map(), P = T.pos, U = T.tri;
  const key = (x, y, z) => x + ',' + y + ',' + z;
  for (let f = 0; f < T.nT; f++) {
    if (!plan.lab[f]) continue;
    const d = sub([T.cen[f * 3], T.cen[f * 3 + 1], T.cen[f * 3 + 2]], pr.c);
    if (dot(d, d) > reach * reach) continue;
    const v = [0, 1, 2].map((k) => U[f * 3 + k] * 3);
    const lo = [0, 1, 2].map((a) => Math.floor((Math.min(P[v[0] + a], P[v[1] + a], P[v[2] + a]) - eps) / cell));
    const hi = [0, 1, 2].map((a) => Math.floor((Math.max(P[v[0] + a], P[v[1] + a], P[v[2] + a]) + eps) / cell));
    for (let x = lo[0]; x <= hi[0]; x++) for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) { const k = key(x, y, z); let L = grid.get(k); if (!L) grid.set(k, (L = [])); L.push(f); }
  }
  if (!grid.size) return null;
  const pt = (i) => [P[i], P[i + 1], P[i + 2]];
  return (p) => {
    const L = grid.get(key(Math.floor(p[0] / cell), Math.floor(p[1] / cell), Math.floor(p[2] / cell))); if (!L) return false;
    for (const f of L) if (pointTri2(p, pt(U[f * 3] * 3), pt(U[f * 3 + 1] * 3), pt(U[f * 3 + 2] * 3)) <= eps * eps) return true;
    return false;
  };
}
function touchesSel(m, onSel) {
  const g = m.getMesh(), V = g.vertProperties, n = g.numProp, nv = V.length / n, step = Math.max(1, Math.floor(nv / 4000));
  for (let i = 0; i < nv; i += step) if (onSel([V[i * n], V[i * n + 1], V[i * n + 2]])) return true;
  return false;
}
// batch: return core and pocket instead of applying them (the caller combines all lines)
function insertCut(T, plan, cap, A, B, o, body, g, batch) {
  const { pr, zLow } = g;
  let keepPocket = false;
  try {
    const tip = insertTipNote(pr, o); if (tip) return { ok: false, note: tip };
    // Sunken selection: the closed selection (A) is inside-out and the rest (B) carries a lid up to the cap, so
    // the cut part comes from the body itself and replaces A; the pocket reaches above the lid and removes it
    const core = g.sunken ? body.intersect(pr.ins.m) : B.intersect(pr.ins.m);
    const bad = insertVolNote(core.volume(), B.volume());
    if (bad) { core.delete(); return { ok: false, note: bad }; }
    let A2 = null, B2 = null;
    if (batch) keepPocket = true;
    else if (g.sunken) { A2 = A instanceof Loc ? new Loc(core, A.win, 0) : core; B2 = B.subtract(pr.pocket.m); }
    else { A2 = A.add(core); core.delete(); B2 = B.subtract(pr.pocket.m); }
    // Check the wall between pocket and outside
    const F = cap.pf || cap, rOut = Math.max(...F.poly2.map((q) => Math.hypot(q[0], q[1])));
    const note = insertBreakout(pr, zLow, body, selectedSurface(T, plan, pr, rOut + pr.depth + 4));
    return batch ? { ok: true, core, pocket: pr.pocket.m, note } : { ok: true, A: A2, B: B2, note };
  } finally { pr.ins.m.delete(); if (!keepPocket) pr.pocket.m.delete(); }
}
// Reasons to leave an insert out: the tapered walls meet before the depth is reached, or the material under the
// selection (vc) is missing or most of the rest (vb)
function insertTipNote(pr, o) { return pr.ins.reached < pr.depth * 0.999 ? tl('Bei {a}° Wandwinkel läuft die Tasche schon nach {d} mm spitz zu. Kleineren Winkel oder geringere Tiefe wählen.', { a: fmt1(o.angle), d: fmt1(pr.ins.reached) }) : ''; }
function insertVolNote(vc, vb) { return vc < 1e-3 ? tl('Unter der Auswahl ist kein Material für die Tasche.') : vc > 0.6 * vb ? tl('Die Tasche würde den größten Teil des Modells wegnehmen. Geringere Tiefe wählen.') : ''; }

const fmt1 = (x) => (Math.round(x * 10) / 10).toLocaleString(locale);

// Block for flattening the tapered pin: same orientation as frustum (x direction u), beyond distance d from the
// axis
function keyBlock(base, N, d, R, h, below) {
  const ref = Math.abs(N[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const u = norm(cross(ref, N)), v = cross(N, u);
  const c = W.Manifold.cube([2 * R + 2, 4 * R + 4, h + below + 2], false).translate([d, -2 * R - 2, -below - 1]);
  const o = base, m = c.transform([u[0], u[1], u[2], 0, v[0], v[1], v[2], 0, N[0], N[1], N[2], 0, o[0], o[1], o[2], 1]);
  c.delete(); return m;
}
export function plugKeyBlock(base, N, d, R, h, below) { return keyBlock(base, N, d, R, h, below); }
function frustum(base, N, r0, r1, h, below) {
  const ref = Math.abs(N[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const u = norm(cross(ref, N)), v = cross(N, u);
  const c = W.Manifold.cylinder(h + below, r0, r1, 48, false).translate([0, 0, -below]);
  const o = base;
  const m = c.transform([u[0], u[1], u[2], 0, v[0], v[1], v[2], 0, N[0], N[1], N[2], 0, o[0], o[1], o[2], 1]);
  c.delete();
  return m;
}

// Score connector candidates on a cut face: as flat as possible (otherwise a magnet/dowel sits at an angle or
// half in the void), as far from the edge as possible, and evenly spaced.
function capRange(T, plan, cap, F, q, r, p0) {
  let lo = 0, hi = 0;
  for (let k = 0; k < 12; k++) {
    const rr = k < 8 ? r : r * 0.5, a = ((k < 8 ? k / 8 : (k - 8) / 4) + (k < 8 ? 0 : 0.125)) * Math.PI * 2;
    const h = dot(sub(liftToCap(T, plan, cap, [q[0] + rr * Math.cos(a), q[1] + rr * Math.sin(a)]), p0), F.normal);
    lo = Math.min(lo, h); hi = Math.max(hi, h);
  }
  // along the axis (from A to B = -normal): how far the face rises and falls around the connector
  return { flat: hi - lo, amin: -hi, amax: -lo };
}
function capFlatness(T, plan, cap, F, q, r, p0) { return capRange(T, plan, cap, F, q, r, p0).flat; }
function edgeDist2(poly, q) {
  let d = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const ax = poly[j][0], ay = poly[j][1], bx = poly[i][0] - ax, by = poly[i][1] - ay;
    const t = Math.max(0, Math.min(1, ((q[0] - ax) * bx + (q[1] - ay) * by) / (bx * bx + by * by || 1)));
    d = Math.min(d, Math.hypot(q[0] - ax - t * bx, q[1] - ay - t * by));
  }
  return d;
}
function rankCapPins(T, plan, cap, F, polys, b, o, fits, n) {
  const pip = (pt) => { let inside = false; for (const poly of polys) for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1]; if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) inside = !inside; } return inside; };
  const step = Math.max(Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1]) / 12, o.radius * 0.75);
  const N = mul(F.normal, -1), R = o.radius + o.tol;
  let cands = [];
  for (let x = b.min[0] + step / 2; x < b.max[0]; x += step) for (let y = b.min[1] + step / 2; y < b.max[1]; y += step) {
    if (!pip([x, y])) continue;
    const q = [x, y], p = liftToCap(T, plan, cap, q);
    const rg = capRange(T, plan, cap, F, q, R, p);
    cands.push({ q, p, axis: N, edge: edgeDist2(F.poly2, q), flat: rg.flat, amin: rg.amin, amax: rg.amax });
  }
  // Prefer flat spots: magnets need an almost flat seat, dowels and pins somewhat less
  const lim = o.mode === 'magnet' ? 0.8 : Math.max(0.5, 0.15 * o.length);
  const flat = cands.filter((c) => c.flat <= lim);
  // Magnets only on (almost) flat spots: otherwise the hole sits at an angle, the edge frays and the magnets do
  // not touch
  if (o.mode === 'magnet' || flat.length >= Math.min(n, cands.length)) cands = flat; else cands.sort((a, c) => a.flat - c.flat);
  const val = (c) => 0.5 * c.edge - 3 * c.flat;
  const picked = [];
  const used = new Set();
  while (picked.length < n) {
    let best = null, bv = -Infinity;
    for (const c of cands) {
      if (used.has(c)) continue;
      let v;
      if (n === 1) v = val(c);
      else if (!picked.length) { const cen = mul(cands.reduce((s2, x) => add(s2, x.p), [0, 0, 0]), 1 / cands.length); v = Math.hypot(...sub(c.p, cen)) + val(c); }
      else { let md = Infinity; for (const pp of picked) md = Math.min(md, Math.hypot(...sub(c.p, pp.p))); if (md < o.minSpacing) continue; v = md + val(c); }
      if (v > bv) { bv = v; best = c; }
    }
    if (!best) break;
    used.add(best);
    if (fits && !fits(best)) continue;
    picked.push(best);
  }
  return picked;
}
// Place user-set connectors (world coordinates) on the cut face
function manualCapPins(T, plan, cap, F, pts, o) {
  const N = mul(F.normal, -1);
  return pts.map((p0) => {
    const q = [dot(sub(p0, F.center), F.basis.u), dot(sub(p0, F.center), F.basis.v)];
    const p = liftToCap(T, plan, cap, q);
    const rg = capRange(T, plan, cap, F, q, o.radius + o.tol, p);
    return { p, axis: N, amin: rg.amin, amax: rg.amax, embed: o.mode === 'magnet' ? 0 : capRelief(T, plan, cap, q, o.radius + o.tol + 0.5, N, p) + 1 };
  });
}

function findCapPins(body, T, plan, cap, ins, o) {
  const F = cap.pf || cap;
  const clearance = o.radius + o.tol + o.wall;
  if (o.pins && o.pins.length) return manualCapPins(T, plan, cap, F, o.pins, o);
  const { polys, b } = ins.inner(clearance);
  if (!polys.length) return [];
  const span = o.mode === 'magnet' ? 2 * (o.length + 2 * o.tol) : o.length + 2 * o.depthExtra;
  const N = mul(F.normal, -1);
  const picked = rankCapPins(T, plan, cap, F, polys, b, o, (c) => fullyInsideExt(body, c.p, F.normal, span + 2 * o.wall, clearance), o.count);
  return picked.map((c) => ({ p: c.p, axis: c.axis, amin: c.amin, amax: c.amax, embed: o.mode === 'magnet' ? 0 : capRelief(T, plan, cap, c.q, o.radius + o.tol + 0.5, N, c.p) + 1 }));
}

// Preview: connector positions on a separation line without boolean operations (same sampling as the cut)
export function capPinPreview(T0, plan, cap, o) {
  const T = plan.T, F = cap.pf || cap;
  if (o.pins && o.pins.length) return manualCapPins(T, plan, cap, F, o.pins, o);
  const ins = inscribed(F.poly2);
  const clearance = o.radius + o.tol + o.wall;
  const { polys, b } = ins.inner(clearance);
  ins.free();
  if (!polys.length) return [];
  return rankCapPins(T, plan, cap, F, polys, b, o, null, o.count * 3).map((c) => ({ p: c.p, axis: c.axis, flat: c.flat }));
}
// For user-set connectors: put a point (world coordinates) onto the cut face, with axis and flatness
export function capPinAt(plan, cap, p0, o) {
  const T = plan.T, F = cap.pf || cap;
  const [m] = manualCapPins(T, plan, cap, F, [p0], o);
  const q = [dot(sub(p0, F.center), F.basis.u), dot(sub(p0, F.center), F.basis.v)];
  return { ...m, flat: capFlatness(T, plan, cap, F, q, o.radius + o.tol, m.p), edge: edgeDist2(F.poly2, q) };
}

// Preview info per cap: tapered pin position without boolean operations
export function capPreview(T0, plan, cap, o) {
  const T = plan.T;
  const F = cap.pf || cap;
  const ins = inscribed(F.poly2);
  const out = mul(F.normal, -1);
  const base = liftToCap(T, plan, cap, ins.center);
  const r0 = ins.radius * (o.size ?? 0.6);
  const tan = Math.tan(((o.taper ?? 8) * Math.PI) / 180);
  const r1 = Math.max(r0 * 0.25, r0 - (o.height ?? 6) * tan);
  let area = 0; const P = F.poly2; for (let i = 0; i < P.length; i++) { const a = P[i], b = P[(i + 1) % P.length]; area += a[0] * b[1] - b[0] * a[1]; }
  ins.free();
  return { base, dir: out, r0, r1, h: o.height ?? 6, inscribedR: ins.radius, area: Math.abs(area) / 2 };
}

// Vertex normals (for lines slightly above the surface)
export function vertexNormals(T) {
  if (T.vn) return T.vn;
  const vn = new Float64Array(T.pos.length);
  for (let f = 0; f < T.nT; f++) for (let k = 0; k < 3; k++) { const v = T.tri[f * 3 + k]; for (let c = 0; c < 3; c++) vn[v * 3 + c] += T.nrm[f * 3 + c] * T.area[f]; }
  for (let v = 0; v < vn.length; v += 3) { const l = Math.hypot(vn[v], vn[v + 1], vn[v + 2]) || 1; vn[v] /= l; vn[v + 1] /= l; vn[v + 2] /= l; }
  T.vn = vn; return vn;
}

// ---------- Magic wand ----------
// Smoothed face normals (so fur, hair and noise do not stop the selection)
function smoothNormals(T, iters) {
  let a = Float64Array.from(T.nrm), b = new Float64Array(a.length);
  for (let it = 0; it < iters; it++) {
    for (let f = 0; f < T.nT; f++) {
      let x = a[f * 3] * T.area[f], y = a[f * 3 + 1] * T.area[f], z = a[f * 3 + 2] * T.area[f];
      for (let k = 0; k < 3; k++) { const g = T.nbr[f * 3 + k]; if (g < 0) continue; x += a[g * 3] * T.area[g]; y += a[g * 3 + 1] * T.area[g]; z += a[g * 3 + 2] * T.area[g]; }
      const l = Math.hypot(x, y, z) || 1; b[f * 3] = x / l; b[f * 3 + 1] = y / l; b[f * 3 + 2] = z / l;
    }
    [a, b] = [b, a];
  }
  return a;
}

// Edge measure for the magic wand: valley strength (>0) or ridge (<0), relative to model size
function wandEdges(T) {
  if (T.wandBend) return T.wandBend;
  if (!T.edgeW) prepareEdges(T);
  // Adapt the smoothing radius to the mesh resolution: about 0.4 % of the diagonal
  const H = T.refH;
  const iters = Math.max(2, Math.min(25, Math.round((0.004 * H / 0.012) / (T.refLen || 1))));
  const sn = smoothNormals(T, iters);
  const out = new Float32Array(T.edgeA.length);
  for (let e = 0; e < out.length; e++) {
    const i = T.edgeA[e], j = T.edgeB[e];
    const dx = T.cen[j * 3] - T.cen[i * 3], dy = T.cen[j * 3 + 1] - T.cen[i * 3 + 1], dz = T.cen[j * 3 + 2] - T.cen[i * 3 + 2];
    const dist = Math.hypot(dx, dy, dz) || 1e-9;
    const c = sn[i * 3] * sn[j * 3] + sn[i * 3 + 1] * sn[j * 3 + 1] + sn[i * 3 + 2] * sn[j * 3 + 2];
    const theta = Math.acos(Math.max(-1, Math.min(1, c)));
    const conc = (sn[i * 3] - sn[j * 3]) * dx + (sn[i * 3 + 1] - sn[j * 3 + 1]) * dy + (sn[i * 3 + 2] - sn[j * 3 + 2]) * dz >= 0;
    const curv = Math.min(5, (theta / dist) * H);
    out[e] = conc ? curv : -curv;
  }
  T.wandBend = out;
  return out;
}

// Magic wand: click on a part. Cuts are searched at several ranges, each placing the boundary in the cheapest
// crease. Without a tolerance change, the boundary that lies best in valleys wins; the tolerance picks a smaller
// or larger candidate.
// tol 0..1: 0.5 = automatic, smaller = tighter, larger = wider
export function wandSelect(T, face, tol = 0.5, info = null, follow = 0.6) {
  if (!T.edgeW) prepareEdges(T);
  if (!T.totalArea) { let s = 0; for (let f = 0; f < T.nT; f++) s += T.area[f]; T.totalArea = s; }
  T.wandCache = T.wandCache || new Map();
  const key = face + ':' + follow;
  let c = T.wandCache.get(key);
  if (!c) {
    const fr = [0.06, 0.1, 0.16, 0.25, 0.38, 0.55];
    const minArea = Math.max(T.totalArea * 2e-4, 30 * (T.refLen || 0) ** 2);
    const run = (seeds) => { const rr = autoCandidates(T, seeds, follow, fr); for (const r of rr) { smoothLabels(T, r.lab, seeds, 2); fillHoles(T, r.lab); let a = 0; for (let f = 0; f < T.nT; f++) if (r.lab[f]) a += T.area[f]; r.area = a; } return rr; };
    let raw = run([{ face, label: 1 }]);
    // If the clicked spot is in a deep groove, the cut encloses only the groove itself. Then use the
    // neighbourhood of the click as the start region as well, so a real part comes out.
    for (const k of [4, 10]) {
      if (raw.some((r) => r.area >= minArea && r.area <= 0.7 * T.totalArea)) break;
      const p = [T.cen[face * 3], T.cen[face * 3 + 1], T.cen[face * 3 + 2]];
      const near = brushFaces(T, face, p, k * (T.refLen || 1));
      const seeds = near.filter((_, i) => i % Math.max(1, Math.floor(near.length / 40)) === 0).map((f) => ({ face: f, label: 1 }));
      raw = run(seeds);
    }
    // merge identical results, sort by size
    raw.sort((x, y) => x.area - y.area);
    const list = [];
    // Tiny results (only the clicked spot in a deep groove) are not a part
    if (info) info.raw = raw.map((r) => +(r.area / T.totalArea).toFixed(5));
    for (const r of raw) {
      if (r.area > 0.7 * T.totalArea || r.area < minArea) continue;
      const last = list[list.length - 1];
      if (last && Math.abs(r.area - last.area) < 0.04 * last.area) { if (r.score < last.score) list[list.length - 1] = r; continue; }
      list.push(r);
    }
    let best = 0;
    for (let i = 1; i < list.length; i++) if (list[i].score < list[best].score * 0.92) best = i;
    c = { list, best };
    while (T.wandCache.size >= 40) T.wandCache.delete(T.wandCache.keys().next().value);
    T.wandCache.set(key, c);
  }
  if (!c.list.length) { const sel = new Uint8Array(T.nT); sel[face] = 1; return sel; }
  const idx = Math.max(0, Math.min(c.list.length - 1, c.best + Math.round((tol - 0.5) * 6)));
  if (info) { info.count = c.list.length; info.index = idx; info.best = c.best; info.frac = c.list[idx].area / T.totalArea; }
  return Uint8Array.from(c.list[idx].lab);
}

// Close holes in the selection (small unselected islands fully surrounded by the selection)
export function fillHoles(T, lab, maxFrac = 0.25) {
  let selA = 0; for (let f = 0; f < T.nT; f++) if (lab[f]) selA += T.area[f];
  const comp = new Int32Array(T.nT).fill(-1), queue = new Int32Array(T.nT); const areas = [];
  for (let f = 0; f < T.nT; f++) {
    if (lab[f] || comp[f] >= 0) continue;
    const id = areas.length; let nq = 1, top = 0; queue[0] = f; comp[f] = id; let a = 0;
    while (top < nq) { const x = queue[top++]; a += T.area[x]; for (let k = 0; k < 3; k++) { const g = T.nbr[x * 3 + k]; if (g >= 0 && !lab[g] && comp[g] < 0) { comp[g] = id; queue[nq++] = g; } } }
    areas.push(a);
  }
  if (areas.length < 2) return lab;
  let big = 0; for (let i = 1; i < areas.length; i++) if (areas[i] > areas[big]) big = i;
  const fill = areas.map((a, i) => i !== big && a < maxFrac * selA);
  for (let f = 0; f < T.nT; f++) { const c = comp[f]; if (c >= 0 && fill[c]) lab[f] = 1; }
  return lab;
}

// Brush: all faces within the radius around a point (connected over the surface)
export function brushFaces(T, face, point, radius) {
  const out = []; const seen = new Set([face]); const q = [face];
  const r2 = radius * radius;
  for (let i = 0; i < q.length; i++) {
    const f = q[i]; out.push(f);
    for (let k = 0; k < 3; k++) {
      const g = T.nbr[f * 3 + k]; if (g < 0 || seen.has(g)) continue; seen.add(g);
      const dx = T.cen[g * 3] - point[0], dy = T.cen[g * 3 + 1] - point[1], dz = T.cen[g * 3 + 2] - point[2];
      if (dx * dx + dy * dy + dz * dz <= r2) q.push(g);
    }
  }
  return out;
}

// Move the boundary of a coarse selection into the nearest crease: min cut only within a band around the
// boundary
export function refineBoundary(T, sel, opts = {}) {
  // Without prepared edges (the full-resolution original), only the edges inside the band are weighted, with the
  // same formulas and in the same order as prepareEdges
  const lazy = !T.edgeW;
  if (lazy) refStats(T);
  const follow = opts.follow ?? 0.6;
  const band = opts.band ?? T.refH * 1.2;
  const nT = T.nT;
  // Distance to the boundary (via centroids)
  const dist = new Float64Array(nT).fill(Infinity); const h = new Heap();
  for (let f = 0; f < nT; f++) for (let k = 0; k < 3; k++) { const g = T.nbr[f * 3 + k]; if (g >= 0 && sel[g] !== sel[f]) { dist[f] = 0; h.push(0, f); break; } }
  if (!h.size) return Uint8Array.from(sel);
  while (h.size) {
    const [d, f] = h.pop(); if (d > dist[f] || d > band) continue;
    for (let k = 0; k < 3; k++) { const g = T.nbr[f * 3 + k]; if (g < 0) continue; const nd = d + Math.hypot(T.cen[g * 3] - T.cen[f * 3], T.cen[g * 3 + 1] - T.cen[f * 3 + 1], T.cen[g * 3 + 2] - T.cen[f * 3 + 2]); if (nd < dist[g]) { dist[g] = nd; h.push(nd, g); } }
  }
  const map = new Int32Array(nT).fill(-1); const ids = [];
  for (let f = 0; f < nT; f++) if (dist[f] <= band) { map[f] = ids.length; ids.push(f); }
  const n = ids.length, S = n, Tt = n + 1;
  const g = new FlowGraph(n + 2, n * 4);
  const INF = 1e18;
  const lam = 0.15 * (1 - follow) + 0.02;
  for (let i = 0; i < n; i++) {
    const f = ids[i];
    let touchS = false, touchT = false;
    for (let k = 0; k < 3; k++) { const nb = T.nbr[f * 3 + k]; if (nb >= 0 && map[nb] < 0) { if (sel[nb]) touchS = true; else touchT = true; } }
    if (touchS) g.addEdge(S, i, INF, 0);
    if (touchT) g.addEdge(i, Tt, INF, 0);
    // slight preference for the original selection, growing with distance from the boundary
    const w = lam * Math.sqrt(T.area[f]) * (dist[f] / band);
    if (w > 0) { if (sel[f]) g.addEdge(S, i, w, 0); else g.addEdge(i, Tt, w, 0); }
  }
  if (!lazy) for (let e = 0; e < T.edgeA.length; e++) {
    const a = map[T.edgeA[e]], b = map[T.edgeB[e]]; if (a < 0 || b < 0) continue;
    const w = T.edgeW[e] * edgeFactor(T.edgeBend[e], follow);
    g.addEdge(a, b, w, w);
  } else for (let a = 0; a < n; a++) {
    const f = ids[a];
    for (let k = 0; k < 3; k++) {
      const h2 = T.nbr[f * 3 + k]; if (h2 < 0 || h2 < f) continue;
      const b = map[h2]; if (b < 0) continue;
      const w = edgeLen(T, f, k) * edgeFactor(edgeBendOf(T, f, h2), follow);
      g.addEdge(a, b, w, w);
    }
  }
  g.maxflow(S, Tt);
  const side = g.sourceSide(S);
  const out = Uint8Array.from(sel);
  for (let i = 0; i < n; i++) out[ids[i]] = side[i] ? 1 : 0;
  smoothLabels(T, out, opts.seeds || [], 2);
  fillHoles(T, out);
  return out;
}

// ---------- Untangle wavy separation lines ----------
// If the separation line runs into grooves and out again, it intersects itself when seen from above. No clean
// cut face can be built from that (the parts would penetrate themselves). Remedy: within a narrow band around
// the line, the position seen from above (inside/outside the smoothed outline) decides which part a face belongs
// to. Small jags disappear this way.
function untangleLabels(T, lab, caps) {
  const out = Uint8Array.from(lab);
  const refLen = T.refLen || 1;
  let changed = 0;
  for (const cap of caps) {
    const { u, v } = cap.basis, c = cap.center;
    const delta = Math.max(0.4, refLen * 2.5);
    let cs = W.CrossSection.ofPolygons([cap.poly2], 'NonZero');
    const step = (cs2, d) => { const r = cs2.offset(d, 'Round', 2, 12); cs2.delete(); return r; };
    cs = step(cs, delta); cs = step(cs, -2 * delta); cs = step(cs, delta); // close and open
    const polys = cs.toPolygons(); cs.delete();
    if (!polys.length) continue;
    const pip = (x, y) => { let inside = false; for (const poly of polys) for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1]; if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside; } return inside; };
    // Band around the line (spatial grid of the line points). A face is in the band when a line point lies closer
    // than `band` to its centre; only faces inside the line's bounding box (grown by the band) can be, so the
    // others are skipped without a lookup. Cells are keyed by one number (grid index inside the box).
    const band = Math.max(1, refLen * 5);
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const vtx of cap.loop) for (let k = 0; k < 3; k++) { const x = T.pos[vtx * 3 + k]; if (x < lo[k]) lo[k] = x; if (x > hi[k]) hi[k] = x; }
    const c0 = lo.map((x) => Math.floor(x / band) - 2), n3 = [0, 1, 2].map((k) => Math.floor(hi[k] / band) - Math.floor(lo[k] / band) + 5);
    const gkey = (ix, iy, iz) => (ix - c0[0]) + n3[0] * ((iy - c0[1]) + n3[1] * (iz - c0[2]));
    const grid = new Map();
    for (const vtx of cap.loop) { const k = gkey(Math.floor(T.pos[vtx * 3] / band), Math.floor(T.pos[vtx * 3 + 1] / band), Math.floor(T.pos[vtx * 3 + 2] / band)); let L = grid.get(k); if (!L) grid.set(k, (L = [])); L.push(vtx); }
    const near = (p) => {
      const ix = Math.floor(p[0] / band), iy = Math.floor(p[1] / band), iz = Math.floor(p[2] / band);
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let d = -1; d <= 1; d++) {
        const L = grid.get(gkey(ix + a, iy + b, iz + d)); if (!L) continue;
        for (const vtx of L) if (Math.hypot(T.pos[vtx * 3] - p[0], T.pos[vtx * 3 + 1] - p[1], T.pos[vtx * 3 + 2] - p[2]) < band) return true;
      }
      return false;
    };
    const bandFaces = [], ins = [];
    let agree = 0, disagree = 0;
    for (let f = 0; f < T.nT; f++) {
      const px = T.cen[f * 3], py = T.cen[f * 3 + 1], pz = T.cen[f * 3 + 2];
      if (px < lo[0] - band || px > hi[0] + band || py < lo[1] - band || py > hi[1] + band || pz < lo[2] - band || pz > hi[2] + band) continue;
      const p = [px, py, pz];
      if (!near(p)) continue;
      const d = sub(p, c); const inside = pip(dot(d, u), dot(d, v));
      bandFaces.push(f); ins.push(inside);
      if ((lab[f] === 1) === inside) agree++; else disagree++;
    }
    const inLabel = agree >= disagree ? 1 : 0;
    bandFaces.forEach((f, i) => { const nl = ins[i] ? inLabel : 1 - inLabel; if (out[f] !== nl) { out[f] = nl; changed++; } });
  }
  if (!changed) return null;
  fillHoles(T, out, 0.02);
  const inv = out.map((x) => 1 - x); fillHoles(T, inv, 0.002);
  for (let f = 0; f < T.nT; f++) out[f] = 1 - inv[f];
  return out;
}

// Like planRegionCut, but untangles strongly wavy lines if needed (up to 4 passes)
export function planRegionCutSafe(T, lab, opts = {}) {
  let plan = planRegionCut(T, lab, opts);
  // Laying the line onto the round brush edge must not tangle it; otherwise the line stays along the triangles
  if (opts.brushes && opts.brushes.length && plan.caps.some((c) => c.film)) {
    const o2 = { ...opts, brushes: null }, p2 = planRegionCut(T, lab, o2);
    if (p2.caps.filter((c) => c.film).length < plan.caps.filter((c) => c.film).length) { plan = p2; opts = o2; }
  }
  for (let it = 0; it < 4; it++) {
    const bad = plan.caps.filter((c) => c.film);
    if (!bad.length) break;
    if (!T.cen) break;
    const nl = untangleLabels(T, plan.lab, bad);
    if (!nl) break;
    const np = planRegionCut(T, nl, opts);
    if (!np.caps.length || np.caps.length !== plan.caps.length) break;
    if (np.caps.filter((c) => c.film).length >= bad.length) break;
    plan = np;
  }
  plan.untangled = plan.lab !== lab;
  return plan;
}

// ---------- Magnetic lasso ----------
// Edge graph of the vertices: cost = length x factor. Very cheap in creases (concave bends), expensive on
// ridges.
function lassoGraph(T) {
  if (T.lg) return T.lg;
  const nV = T.pos.length / 3, nH = T.tri.length;
  const off = new Uint32Array(nV + 1);
  for (let i = 0; i < nH; i++) off[T.tri[i] + 1]++;
  for (let v = 0; v < nV; v++) off[v + 1] += off[v];
  const fill = off.slice(0, nV);
  const to = new Uint32Array(nH), w = new Float32Array(nH);
  // Smooth face normals slightly so fur and noise do not create false creases
  const sn = Float64Array.from(T.nrm);
  for (let it = 0; it < 2; it++) {
    const nx = new Float64Array(sn.length);
    for (let f = 0; f < T.nT; f++) {
      let x = sn[f * 3] * 2, y = sn[f * 3 + 1] * 2, z = sn[f * 3 + 2] * 2;
      for (let k = 0; k < 3; k++) { const g = T.nbr[f * 3 + k]; if (g < 0) continue; x += sn[g * 3]; y += sn[g * 3 + 1]; z += sn[g * 3 + 2]; }
      const l = Math.hypot(x, y, z) || 1; nx[f * 3] = x / l; nx[f * 3 + 1] = y / l; nx[f * 3 + 2] = z / l;
    }
    sn.set(nx);
  }
  for (let f = 0; f < T.nT; f++) for (let k = 0; k < 3; k++) {
    const a = T.tri[f * 3 + k], b = T.tri[f * 3 + (k + 1) % 3], g = T.nbr[f * 3 + k];
    const L = Math.hypot(T.pos[b * 3] - T.pos[a * 3], T.pos[b * 3 + 1] - T.pos[a * 3 + 1], T.pos[b * 3 + 2] - T.pos[a * 3 + 2]);
    let fac = 1;
    if (g >= 0) {
      const c = Math.max(-1, Math.min(1, sn[f * 3] * sn[g * 3] + sn[f * 3 + 1] * sn[g * 3 + 1] + sn[f * 3 + 2] * sn[g * 3 + 2]));
      const th = Math.acos(c);
      const conc = (sn[f * 3] - sn[g * 3]) * (T.cen[g * 3] - T.cen[f * 3]) + (sn[f * 3 + 1] - sn[g * 3 + 1]) * (T.cen[g * 3 + 1] - T.cen[f * 3 + 1]) + (sn[f * 3 + 2] - sn[g * 3 + 2]) * (T.cen[g * 3 + 2] - T.cen[f * 3 + 2]) > 0;
      fac = conc ? 0.04 + 0.96 * Math.exp(-th / 0.22) : 1 + 2 * th;
    }
    const i = fill[a]++; to[i] = b; w[i] = L * fac;
  }
  T.lg = { off, to, w };
  return T.lg;
}

// Shortest path (Dijkstra with binary heap) from vertex s to t. allowed(v) restricts the search (optional).
function lassoSeg(T, s, t, allowed = null, free = false, straight = false) {
  if (s === t) return [s];
  const G = lassoGraph(T), nV = T.pos.length / 3;
  const dist = T.lgDist && T.lgDist.length === nV ? T.lgDist : (T.lgDist = new Float64Array(nV));
  const prev = T.lgPrev && T.lgPrev.length === nV ? T.lgPrev : (T.lgPrev = new Int32Array(nV));
  const touched = [];
  dist.fill(Infinity); // simple, a few ms for 1-2 million vertices
  const hv = [], hd = [];
  const push = (v, d) => { let i = hv.length; hv.push(v); hd.push(d); while (i > 0) { const p = (i - 1) >> 1; if (hd[p] <= d) break; hv[i] = hv[p]; hd[i] = hd[p]; i = p; } hv[i] = v; hd[i] = d; };
  const pop = () => { const v = hv[0], d = hd[0]; const lv = hv.pop(), ld = hd.pop(); if (hv.length) { let i = 0; const n = hv.length; for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && hd[c + 1] < hd[c]) c++; if (hd[c] >= ld) break; hv[i] = hv[c]; hd[i] = hd[c]; i = c; } hv[i] = lv; hd[i] = ld; } return [v, d]; };
  // Slight penalty for deviating from the direct connection: prevents detours and zigzag on smooth surfaces
  // without overriding creases (which are up to 25 times cheaper)
  const P = T.pos, ax = P[s * 3], ay = P[s * 3 + 1], az = P[s * 3 + 2];
  const bx = P[t * 3] - ax, by = P[t * 3 + 1] - ay, bz = P[t * 3 + 2] - az, bl2 = bx * bx + by * by + bz * bz || 1;
  // Without snapping: plain path length instead of crease weight, pulled more strongly towards the direct line
  const h2 = Math.max(bl2 * (free ? 0.01 : 0.04), 1e-6);
  // Straight (path tool): the line keeps to the plane through both points that stands upright on the surface, so
  // it looks like a straight stroke seen from above the surface. Strong penalty for leaving that plane, a weak
  // one for leaving the chord (picks the near side of the model).
  let pn = null, hp2 = 1;
  // straight may carry the plane: normal, followed by a point on it (the same plane on the working mesh and on
  // the original)
  let ox = 0, oy = 0, oz = 0;
  if (straight) {
    pn = Array.isArray(straight) ? straight.slice(0, 3) : pathPlaneNormal(T, s, t);
    if (pn && Array.isArray(straight) && straight.length >= 6) { ox = ax - straight[3]; oy = ay - straight[4]; oz = az - straight[5]; }
    if (pn) hp2 = Math.pow(Math.max(0.5 * (T.refLen || 0.5), 1e-4), 2);
  }
  const pen = (u) => {
    const px = P[u * 3] - ax, py = P[u * 3 + 1] - ay, pz = P[u * 3 + 2] - az; const tt = Math.max(0, Math.min(1, (px * bx + py * by + pz * bz) / bl2)); const dx = px - tt * bx, dy = py - tt * by, dz = pz - tt * bz;
    if (pn) { const dp = (px + ox) * pn[0] + (py + oy) * pn[1] + (pz + oz) * pn[2]; return 1 + (dp * dp) / hp2 + (dx * dx + dy * dy + dz * dz) / (bl2 * 0.25); }
    return 1 + (dx * dx + dy * dy + dz * dz) / h2;
  };
  dist[s] = 0; prev[s] = -1; push(s, 0);
  while (hv.length) {
    const [v, d] = pop();
    if (d > dist[v]) continue;
    if (v === t) break;
    for (let i = G.off[v]; i < G.off[v + 1]; i++) {
      const u = G.to[i]; if (allowed && !allowed(u)) continue;
      const w = free ? Math.hypot(P[u * 3] - P[v * 3], P[u * 3 + 1] - P[v * 3 + 1], P[u * 3 + 2] - P[v * 3 + 2]) : G.w[i];
      const nd = d + w * pen(u);
      if (nd < dist[u]) { dist[u] = nd; prev[u] = v; push(u, nd); }
    }
  }
  if (dist[t] === Infinity) return null;
  const path = []; for (let v = t; v !== -1; v = prev[v]) path.push(v);
  return path.reverse();
}

// Nearest vertex to a point (for a clicked triangle: one of its vertices)
export function nearestVertex(T, p, face = -1) {
  if (face >= 0) { let b = -1, bd = Infinity; for (let k = 0; k < 3; k++) { const v = T.tri[face * 3 + k]; const d = Math.hypot(T.pos[v * 3] - p[0], T.pos[v * 3 + 1] - p[1], T.pos[v * 3 + 2] - p[2]); if (d < bd) { bd = d; b = v; } } return b; }
  let b = -1, bd = Infinity; const n = T.pos.length / 3;
  for (let v = 0; v < n; v++) { const dx = T.pos[v * 3] - p[0], dy = T.pos[v * 3 + 1] - p[1], dz = T.pos[v * 3 + 2] - p[2]; const d = dx * dx + dy * dy + dz * dz; if (d < bd) { bd = d; b = v; } }
  return b;
}

// Line through the points (vertex indices); closed: back to the first point. Returns the vertex sequence per
// segment (without a duplicate start point).
export function lassoPath(T, verts, closed, allowed = null, free = false, straight = false) {
  const segs = [];
  const n = verts.length;
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const st = Array.isArray(straight) ? straight[i] || true : straight;
    const p = lassoSeg(T, verts[i], verts[(i + 1) % n], allowed, free || !!st, st);
    segs.push(p || [verts[i], verts[(i + 1) % n]]);
  }
  return segs;
}

// Determine the faces on both sides of a closed line (vertex sequence). Returns a label array (1 = smaller side,
// or the side that prefer() hits most) or null
// extra: further closed loops that also act as borders (a band between two lines: one line alone does not divide
// a surface that has a handle, such as an arm attached at both ends)
export function regionFromLoop(T, loopVerts, prefer = null, extra = null) {
  const nV = T.pos.length / 3;
  const bar = new Set();
  for (const lp of [loopVerts, ...(extra || [])]) for (let i = 0; i < lp.length; i++) { const a = lp[i], b = lp[(i + 1) % lp.length]; if (a === b) continue; bar.add(a < b ? a * nV + b : b * nV + a); }
  const comp = new Int32Array(T.nT).fill(-1); const comps = [];
  for (let f = 0; f < T.nT; f++) {
    if (comp[f] >= 0) continue;
    const id = comps.length; const mem = [f]; comp[f] = id; let a = 0;
    for (let i = 0; i < mem.length; i++) {
      const x = mem[i]; a += T.area[x];
      for (let k = 0; k < 3; k++) {
        const g = T.nbr[x * 3 + k]; if (g < 0 || comp[g] >= 0) continue;
        const p = T.tri[x * 3 + k], q = T.tri[x * 3 + (k + 1) % 3];
        if (bar.has(p < q ? p * nV + q : q * nV + p)) continue;
        comp[g] = id; mem.push(g);
      }
    }
    comps.push({ mem, a });
  }
  if (comps.length < 2) return null;
  const lab = new Uint8Array(T.nT);
  if (prefer) {
    for (const c of comps) { let s = 0; for (const f of c.mem) s += prefer[f] ? T.area[f] : 0; if (s > 0.5 * c.a) for (const f of c.mem) lab[f] = 1; }
  } else {
    const big = comps.reduce((m, c) => (c.a > m.a ? c : m));
    for (const c of comps) if (c !== big) for (const f of c.mem) lab[f] = 1;
  }
  return lab;
}

// Retrace a lasso on a finer mesh (the original): transfer the points and search the path only within a tube
// around the coarse line (fast, and stays in the intended crease).
export function lassoOnFine(H, pts3, coarseLine, tube, prefer = null, free = false, straight = false) {
  const cell = tube;
  const grid = new Set();
  const k3 = (x, y, z) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
  for (const p of coarseLine) grid.add(k3(p[0], p[1], p[2]));
  const allowed = (v) => {
    const x = H.pos[v * 3], y = H.pos[v * 3 + 1], z = H.pos[v * 3 + 2];
    const ix = Math.floor(x / cell), iy = Math.floor(y / cell), iz = Math.floor(z / cell);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) if (grid.has(`${ix + a},${iy + b},${iz + c}`)) return true;
    return false;
  };
  const verts = pts3.map((p) => nearestVertex(H, p));
  const segs = lassoPath(H, verts, true, allowed, free, straight);
  const loop = [];
  for (const s of segs) for (let i = 0; i < s.length - 1; i++) loop.push(s[i]);
  return { loop, lab: regionFromLoop(H, loop, prefer) };
}

// ---------- Transfer a brush stroke geometrically ----------
// Instead of the coarse triangles of the working mesh, the actual brush path counts: all triangles whose centre
// lies at most r from the stroke (a chain of capsules between the brush points). Filling only spreads connected
// from the triangles that were hit for sure, so the brush does not paint through thin walls.
export function brushOnFine(H, stamps, r, seedLab, mask = null) {
  const S = stamps.length;
  const segDist2 = (x, y, z) => {
    let best = Infinity;
    for (let i = 0; i < S; i++) {
      const a = stamps[i], b = stamps[Math.min(i + 1, S - 1)];
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], L2 = ux * ux + uy * uy + uz * uz;
      let t = L2 > 0 ? ((x - a[0]) * ux + (y - a[1]) * uy + (z - a[2]) * uz) / L2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
      const dx = x - a[0] - ux * t, dy = y - a[1] - uy * t, dz = z - a[2] - uz * t, d = dx * dx + dy * dy + dz * dz;
      if (d < best) best = d;
    }
    return best;
  };
  // coarse bound: bounding box of the brush points
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (const p of stamps) for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], p[k] - r); mx[k] = Math.max(mx[k], p[k] + r); }
  const r2 = r * r, lab = new Uint8Array(H.nT), seen = new Uint8Array(H.nT), q = [];
  const inside = (f) => { if (mask && !mask[f]) return false; const x = H.cen[f * 3], y = H.cen[f * 3 + 1], z = H.cen[f * 3 + 2]; if (x < mn[0] || y < mn[1] || z < mn[2] || x > mx[0] || y > mx[1] || z > mx[2]) return false; return segDist2(x, y, z) <= r2; };
  for (let f = 0; f < H.nT; f++) if (seedLab[f] && inside(f)) { lab[f] = 1; seen[f] = 1; q.push(f); }
  while (q.length) {
    const f = q.pop();
    for (let k = 0; k < 3; k++) { const g = H.nbr[f * 3 + k]; if (g < 0 || seen[g]) continue; seen[g] = 1; if (inside(g)) { lab[g] = 1; q.push(g); } }
  }
  return lab;
}

// Lines where a vertex field equals 0.5 (crossing triangles), as a list of segments
export function isoSegments(T, w, lv = 0.5, skip = null) {
  const out = [];
  const P = (v) => [T.pos[v * 3], T.pos[v * 3 + 1], T.pos[v * 3 + 2]];
  const mid = (a, b) => { const t = (lv - w[a]) / (w[b] - w[a]); const A = P(a), B = P(b); return [A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t, a, b]; };
  for (let f = 0; f < T.nT; f++) {
    if (skip && skip[f]) continue;
    const v = [T.tri[f * 3], T.tri[f * 3 + 1], T.tri[f * 3 + 2]];
    const pts = [];
    for (let k = 0; k < 3; k++) { const a = v[k], b = v[(k + 1) % 3]; if ((w[a] >= lv) !== (w[b] >= lv)) pts.push(mid(a, b)); }
    if (pts.length === 2) out.push(pts[0], pts[1]);
  }
  return out;
}

// Remove small selected islands away from the main selection (otherwise loose slivers are created by the cut)
export function dropSpecks(T, lab, minFrac = 0.02) {
  const comp = new Int32Array(T.nT).fill(-1), comps = [];
  for (let f = 0; f < T.nT; f++) {
    if (!lab[f] || comp[f] >= 0) continue;
    const id = comps.length, mem = [f]; comp[f] = id; let a = 0;
    for (let i = 0; i < mem.length; i++) { const x = mem[i]; a += T.area[x]; for (let k = 0; k < 3; k++) { const g = T.nbr[x * 3 + k]; if (g >= 0 && lab[g] && comp[g] < 0) { comp[g] = id; mem.push(g); } } }
    comps.push({ mem, a });
  }
  if (comps.length < 2) return lab;
  const big = Math.max(...comps.map((c) => c.a));
  for (const c of comps) if (c.a < minFrac * big) for (const f of c.mem) lab[f] = 0;
  return lab;
}

// Remove thin spikes and slits: if the selection runs into a groove as a narrow strip (or a narrow strip inside
// it stays unselected), the cut would leave hanging spikes on one part and matching notches in the other.
// Morphological opening over the surface: shrink by r first, then grow by r. Anything narrower than about 2*r
// disappears; regions that vanish completely while shrinking (eyes, buttons) stay unchanged. Then the same for
// the unselected side. Returns the number of changed triangles.
function geoDist(T, seeds, inside, maxD) {
  const dist = new Float64Array(T.nT).fill(Infinity), h = new Heap();
  for (const f of seeds) { dist[f] = 0; h.push(0, f); }
  while (h.size) {
    const [d, f] = h.pop(); if (d > dist[f] || d > maxD) continue;
    for (let k = 0; k < 3; k++) {
      const g = T.nbr[f * 3 + k]; if (g < 0 || !inside(g)) continue;
      const nd = d + Math.hypot(T.cen[g * 3] - T.cen[f * 3], T.cen[g * 3 + 1] - T.cen[f * 3 + 1], T.cen[g * 3 + 2] - T.cen[f * 3 + 2]);
      if (nd < dist[g]) { dist[g] = nd; h.push(nd, g); }
    }
  }
  return dist;
}
function openSide(T, lab, val, r) {
  const inS = (f) => lab[f] === val;
  const border = [];
  for (let f = 0; f < T.nT; f++) if (inS(f)) for (let k = 0; k < 3; k++) { const g = T.nbr[f * 3 + k]; if (g >= 0 && !inS(g)) { border.push(f); break; } }
  if (!border.length) return 0;
  const d1 = geoDist(T, border, inS, r * 1.01);
  // Core: farther than r from the edge
  const core = []; for (let f = 0; f < T.nT; f++) if (inS(f) && !(d1[f] <= r)) core.push(f);
  const d2 = geoDist(T, core, inS, r * 1.25 + (T.refLen || 0));
  // Connected regions without a core (small ones) stay as they are
  const comp = new Int32Array(T.nT).fill(-1), hasCore = [];
  for (let f = 0; f < T.nT; f++) {
    if (!inS(f) || comp[f] >= 0) continue;
    const id = hasCore.length, q = [f]; comp[f] = id; let c = false;
    for (let i = 0; i < q.length; i++) { const x = q[i]; if (d2[x] === 0) c = true; for (let k = 0; k < 3; k++) { const g = T.nbr[x * 3 + k]; if (g >= 0 && inS(g) && comp[g] < 0) { comp[g] = id; q.push(g); } } }
    hasCore.push(c);
  }
  let n = 0;
  for (let f = 0; f < T.nT; f++) if (inS(f) && hasCore[comp[f]] && !(d2[f] <= r * 1.25 + (T.refLen || 0))) { lab[f] = val ? 0 : 1; n++; }
  return n;
}
export function openLabels(T, lab, r) {
  if (!(r > 0)) return 0;
  return openSide(T, lab, 1, r) + openSide(T, lab, 0, r);
}

export function protectSelection(T, sel, lab, sub, minFrac = 0) {
  const comps = (mask) => {
    const seen = new Uint8Array(T.nT), out = [];
    for (let f = 0; f < T.nT; f++) {
      if (!mask(f) || seen[f]) continue;
      const mem = [f]; seen[f] = 1;
      for (let i = 0; i < mem.length; i++) { const x = mem[i]; for (let k = 0; k < 3; k++) { const g = T.nbr[x * 3 + k]; if (g >= 0 && !seen[g] && mask(g)) { seen[g] = 1; mem.push(g); } } }
      out.push(mem);
    }
    return out;
  };
  let changed = 0;
  const area = (mem, pred) => { let a = 0, b = 0; for (const f of mem) { a += T.area[f]; if (pred(f)) b += T.area[f]; } return b / (a || 1); };
  // Selected regions: at least 60 % must remain
  // minFrac: do not restore tiny slivers (smaller than this fraction of the largest region)
  const selComps = comps((f) => sel[f] === 1);
  const sz = minFrac > 0 ? selComps.map((mem) => mem.reduce((a, f) => a + T.area[f], 0)) : null, big = sz ? Math.max(0, ...sz) : 0;
  selComps.forEach((mem, i) => { if (sz && sz[i] < minFrac * big) return; if (area(mem, (f) => lab[f] === 1) < 0.6) for (const f of mem) { changed += lab[f] !== 1; lab[f] = 1; } });
  // Subtracted regions: at most 40 % may reappear
  if (sub) for (const mem of comps((f) => sub[f] === 1 && sel[f] === 0)) if (area(mem, (f) => lab[f] === 1) > 0.4) for (const f of mem) { changed += lab[f] !== 0; lab[f] = 0; }
  return changed;
}

// From the coarse selection to the cut plan (runs in the worker): move into the crease, protect regions, remove
// spikes, take over brush/lasso exactly, fill spots, plan separation lines.
export function regionPipeline(T, sel, sub, o) {
  // snapSel: only the magic wand part snaps; brush/lasso are applied exactly on top afterwards
  const base = o.snapSel || sel;
  let lab = o.snap ? refineBoundary(T, base, { follow: o.follow }) : fillHoles(T, Uint8Array.from(base));
  protectSelection(T, base, lab, sub);
  if (o.snap && o.openR) openLabels(T, lab, o.openR);
  const keepLab = o.overrides && o.overrides.length ? Uint8Array.from(lab) : null;
  // The snapped magic wand part on its own: when cutting, brush strokes are painted again on the original on top of it
  const wandLab = keepLab && o.snapSel ? Uint8Array.from(lab) : null;
  for (const ov of o.overrides || []) for (const f of ov.faces) lab[f] = ov.op === 'sub' ? 0 : 1;
  // Lines of the path tool are kept exactly as drawn: their edge is not smoothed like a brush edge
  const soft = (o.overrides || []).filter((ov) => !ov.exact);
  if (keepLab && soft.length && o.smoothBrush !== false) { for (const ov of o.overrides) if (ov.op === 'sub') for (const f of ov.faces) keepLab[f] = 0; smoothBrushEdge(T, lab, soft, keepLab); }
  for (const ov of o.overrides || []) if (ov.exact) for (const f of ov.faces) lab[f] = ov.op === 'sub' ? 0 : 1;
  lab = dropSpecks(T, fillHoles(T, lab, 0.05), 0.02);
  // Whatever the user selected (magic wand, brush) must not disappear entirely through spike removal or the spot
  // filter (e.g. a small eyebrow after a brush stroke)
  protectSelection(T, sel, lab, sub, 0.02);
  if (o.noPlan) return { loops: [], caps: [], extra: { base: T.pos.length / 3, list: [] }, lab, T, untangled: false, wandLab };
  let plan = planRegionCutSafe(T, lab, o.line || {});
  if (plan.untangled && protectSelection(T, sel, plan.lab, sub)) plan = planRegionCut(T, plan.lab, o.line || {});
  if (wandLab) plan.wandLab = wandLab;
  return plan;
}

// Smooth the brush edge: the brush colours whole triangles, so single jags (one triangle sticking out) and
// notches (one missing) remain at the edge. Only within the brush strokes plus a ring around them: a triangle
// whose neighbours are mostly (2 of 3) different takes over their state. Repeated until nothing flips (at most 6
// passes). Magic wand selections further away stay untouched.
export function smoothBrushEdge(T, lab, overrides, keep = null, passes = 6) {
  const band = new Uint8Array(T.nT); let list = [];
  for (const ov of overrides) for (const f of ov.faces) if (!band[f]) { band[f] = 1; list.push(f); }
  for (const f of list.slice()) for (let k = 0; k < 3; k++) { const g = T.nbr[f * 3 + k]; if (g >= 0 && !band[g]) { band[g] = 1; list.push(g); } }
  let flips = 0;
  // 1) Blur: share of "selected" (by area) within radius r over the surface; selected from one half upward.
  // Smooths staircases, not just single jags.
  const r = (globalThis.__brushR ?? 2.5) * (T.refLen || 1);
  if (r > 0) {
    const nl = new Uint8Array(list.length), seen = new Int32Array(T.nT).fill(-1);
    list.forEach((f, i) => {
      const cx = T.cen[f * 3], cy = T.cen[f * 3 + 1], cz = T.cen[f * 3 + 2], q = [f]; seen[f] = i; let a = 0, s1 = 0;
      for (let j = 0; j < q.length; j++) {
        const x = q[j]; a += T.area[x]; if (lab[x]) s1 += T.area[x];
        for (let k = 0; k < 3; k++) { const g = T.nbr[x * 3 + k]; if (g < 0 || seen[g] === i) continue; seen[g] = i; if (Math.hypot(T.cen[g * 3] - cx, T.cen[g * 3 + 1] - cy, T.cen[g * 3 + 2] - cz) <= r) q.push(g); }
      }
      nl[i] = s1 * 2 >= a ? 1 : 0;
    });
    list.forEach((f, i) => { if (lab[f] !== nl[i] && !(keep && keep[f] && !nl[i])) { lab[f] = nl[i]; flips++; } });
  }
  // 2) remaining single jags
  for (let p = 0; p < passes; p++) {
    const flip = [];
    for (const f of list) {
      let diff = 0, n = 0;
      for (let k = 0; k < 3; k++) { const g = T.nbr[f * 3 + k]; if (g < 0) continue; n++; if (lab[g] !== lab[f]) diff++; }
      if (n === 3 && diff >= 2 && !(keep && keep[f] && lab[f])) flip.push(f);
    }
    if (!flip.length) break;
    for (const f of flip) if (!(keep && keep[f] && lab[f])) { lab[f] = lab[f] ? 0 : 1; flips++; }
  }
  return flips;
}

// Crease snapping must not swallow selected regions: if a region is at most as wide as the search band (e.g.
// eyes, buttons), the min cut finds "no boundary at all" cheapest and deletes it. For each connected region of
// the selection before snapping: if less than keep of its area remains, the previous selection applies.
export function protectComponents(T, before, after, keep = 0.6) {
  const seen = new Uint8Array(T.nT); let restored = 0;
  for (let f = 0; f < T.nT; f++) {
    if (!before[f] || seen[f]) continue;
    const mem = [f]; seen[f] = 1; let a = 0, b = 0;
    for (let i = 0; i < mem.length; i++) { const x = mem[i]; a += T.area[x]; if (after[x]) b += T.area[x]; for (let k = 0; k < 3; k++) { const g = T.nbr[x * 3 + k]; if (g >= 0 && before[g] && !seen[g]) { seen[g] = 1; mem.push(g); } } }
    if (b < keep * a) { restored++; for (const x of mem) after[x] = 1; }
  }
  return restored;
}

// Brush along the surface: distance is measured over the surface, not through space. This way the brush does not
// jump across grooves onto the neighbouring part (e.g. under armour) and the edge stays clean. Returns triangles
// and their surface distance to the brush point.
export function brushGeodesic(T, face, point, radius) {
  const dist = new Map(), out = [], h = new Heap();
  const d0 = Math.hypot(T.cen[face * 3] - point[0], T.cen[face * 3 + 1] - point[1], T.cen[face * 3 + 2] - point[2]);
  dist.set(face, d0); h.push(d0, face);
  while (h.size) {
    const [d, f] = h.pop(); if (d > dist.get(f)) continue;
    out.push(f, d);
    for (let k = 0; k < 3; k++) {
      const g = T.nbr[f * 3 + k]; if (g < 0) continue;
      const nd = d + Math.hypot(T.cen[g * 3] - T.cen[f * 3], T.cen[g * 3 + 1] - T.cen[f * 3 + 1], T.cen[g * 3 + 2] - T.cen[f * 3 + 2]);
      if (nd > radius) continue;
      const od = dist.get(g); if (od === undefined || nd < od) { dist.set(g, nd); h.push(nd, g); }
    }
  }
  return out; // [f0, d0, f1, d1, ...]
}

// ---------- Colours ----------
// Transfer the colour per triangle from one mesh to another (after cuts, connectors, mesh rebuilds). Each target
// triangle gets the colour of the nearest source triangle with similar orientation; new faces (cut faces, holes)
// do not lie on the old surface and stay uncoloured (0).
export function transferPaint(sPos, sTri, paint, dPos, dTri) {
  const nS = sTri.length / 3, nD = dTri.length / 3, out = new Uint8Array(nD);
  if (!paint || !paint.some((v) => v)) return out;
  const cen = (P, T, t, o) => { const a = T[t * 3] * 3, b = T[t * 3 + 1] * 3, c = T[t * 3 + 2] * 3; o[0] = (P[a] + P[b] + P[c]) / 3; o[1] = (P[a + 1] + P[b + 1] + P[c + 1]) / 3; o[2] = (P[a + 2] + P[b + 2] + P[c + 2]) / 3; };
  const nrm = (P, T, t, o) => { const a = T[t * 3] * 3, b = T[t * 3 + 1] * 3, c = T[t * 3 + 2] * 3; const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx, l = Math.hypot(x, y, z) || 1; o[0] = x / l; o[1] = y / l; o[2] = z / l; return l / 2; };
  // only coloured source triangles and their neighbourhood count: grid over all source triangles
  let sumL = 0; const c = [0, 0, 0], n = [0, 0, 0];
  for (let t = 0; t < nS; t += Math.max(1, Math.floor(nS / 20000))) { const a = sTri[t * 3] * 3, b = sTri[t * 3 + 1] * 3; sumL += Math.hypot(sPos[b] - sPos[a], sPos[b + 1] - sPos[a + 1], sPos[b + 2] - sPos[a + 2]); }
  const L = sumL / Math.min(nS, 20000) || 1, cs = L * 1.5;
  const key = (x, y, z) => ((Math.floor(x / cs) * 73856093) ^ (Math.floor(y / cs) * 19349663) ^ (Math.floor(z / cs) * 83492791)) >>> 0;
  const cells = new Map(), sc = new Float32Array(nS * 3), sn = new Float32Array(nS * 3);
  for (let t = 0; t < nS; t++) {
    cen(sPos, sTri, t, c); nrm(sPos, sTri, t, n);
    sc.set(c, t * 3); sn.set(n, t * 3);
    const k = key(c[0], c[1], c[2]); let a = cells.get(k); if (!a) { a = []; cells.set(k, a); } a.push(t);
  }
  const maxD2 = (L * 1.2) ** 2;
  for (let t = 0; t < nD; t++) {
    cen(dPos, dTri, t, c); nrm(dPos, dTri, t, n);
    const ix = Math.floor(c[0] / cs), iy = Math.floor(c[1] / cs), iz = Math.floor(c[2] / cs);
    let best = -1, bd = Infinity;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const a = cells.get((((ix + dx) * 73856093) ^ ((iy + dy) * 19349663) ^ ((iz + dz) * 83492791)) >>> 0); if (!a) continue;
      for (const s of a) {
        if (sn[s * 3] * n[0] + sn[s * 3 + 1] * n[1] + sn[s * 3 + 2] * n[2] < 0.5) continue;
        const d2 = (sc[s * 3] - c[0]) ** 2 + (sc[s * 3 + 1] - c[1]) ** 2 + (sc[s * 3 + 2] - c[2]) ** 2;
        if (d2 < bd) { bd = d2; best = s; }
      }
    }
    if (best >= 0 && bd <= maxD2) out[t] = paint[best];
  }
  return out;
}

// ---------- Automatic part suggestions (seed-based) ----------
// Splits the surface purely geometrically into parts bounded by creases (e.g. head, arms, weapon). Method:
// evenly distributed start faces (farthest point first), the magic wand runs on each with default tolerance.
// Results whose boundary lies cleanly in valleys (small edge factor) are taken first, strongly overlapping ones
// are discarded. What remains is the body (label 0). Runs in the worker.
// Result: owner[f] = suggestion number (1 ...) or 0, parts = [{ id, seed, area, frac, score, center }].
export function autoPartsOld(T, opts = {}) {
  const follow = opts.follow ?? 0.6, K = opts.seeds ?? 36, say = opts.progress || (() => {});
  if (!T.edgeW) prepareEdges(T);
  if (!T.totalArea) { let s = 0; for (let f = 0; f < T.nT; f++) s += T.area[f]; T.totalArea = s; }
  const nT = T.nT, C = T.cen;
  // Start faces: farthest point first, beginning with the highest point
  const seeds = [], d = new Float64Array(nT).fill(Infinity);
  let f = 0; for (let g = 1; g < nT; g++) if (C[g * 3 + 2] > C[f * 3 + 2]) f = g;
  for (let k = 0; k < K; k++) {
    seeds.push(f);
    const x = C[f * 3], y = C[f * 3 + 1], z = C[f * 3 + 2];
    let best = -1, bd = -1;
    for (let g = 0; g < nT; g++) { const dx = C[g * 3] - x, dy = C[g * 3 + 1] - y, dz = C[g * 3 + 2] - z, q = dx * dx + dy * dy + dz * dz; if (q < d[g]) d[g] = q; if (d[g] > bd) { bd = d[g]; best = g; } }
    if (best < 0 || bd <= 0) break; f = best;
  }
  const minFrac = opts.minFrac ?? 0.004, maxFrac = opts.maxFrac ?? 0.45;
  const covered = new Uint8Array(nT), cands = [];
  for (let i = 0; i < seeds.length; i++) {
    const s = seeds[i];
    if (covered[s]) continue; // already inside a found part: same result expected
    say(tl('Suche Bauteile … {p} %', { p: Math.round((100 * i) / seeds.length) }));
    const info = {};
    const lab = wandSelect(T, s, 0.5, info, follow);
    const c = T.wandCache && T.wandCache.get(s + ':' + follow);
    const score = c && c.list.length ? c.list[info.index].score : Infinity;
    if (T.wandCache) T.wandCache.delete(s + ':' + follow);
    if (!info.count || !(info.frac >= minFrac && info.frac <= maxFrac)) continue;
    let n = 0; for (let g = 0; g < nT; g++) if (lab[g]) n++;
    const faces = new Int32Array(n); n = 0; for (let g = 0; g < nT; g++) if (lab[g]) { faces[n++] = g; covered[g] = 1; }
    cands.push({ seed: s, faces, frac: info.frac, score });
  }
  // Clean boundaries first; at equal quality, smaller parts first (arm before torso)
  cands.sort((a, b) => a.score - b.score || a.frac - b.frac);
  const owner = new Uint16Array(nT), parts = [];
  for (const k of cands) {
    let taken = 0; for (const g of k.faces) if (owner[g]) taken++;
    if (taken > 0.25 * k.faces.length) continue;
    const id = parts.length + 1; if (id > 60000) break;
    let a = 0; const cen = [0, 0, 0];
    for (const g of k.faces) if (!owner[g]) { owner[g] = id; a += T.area[g]; for (let j = 0; j < 3; j++) cen[j] += T.area[g] * C[g * 3 + j]; }
    if (a > 0) for (let j = 0; j < 3; j++) cen[j] /= a;
    parts.push({ id, seed: k.seed, area: a, frac: a / T.totalArea, score: +k.score.toFixed(4), center: cen });
  }
  return { owner, parts, tried: cands.length };
}


// ---------- Part suggestions (region merging) ----------
// Faster and more accurate than the seed-based method above.
// Steps: 1) creases on a coarse scale (normals smoothed first, fine grooves do not count), 2) ~3000 small
// regions grown along the creases (cached per surface), 3) merge step by step, weakest boundary (mean crease
// strength) first, until all remaining boundaries are stronger than tau, 4) small leftovers go to a neighbour.
// Detail level: tau (larger = coarser parts).
export function autoParts(T, opts = {}) {
  const say = opts.progress || (() => {});
  if (!T.edgeW) prepareEdges(T);
  say(tl('Suche Bauteile … Kehlen'));
  if (!T.bendCoarse) T.bendCoarse = smoothBend(T, 10);
  say(tl('Suche Bauteile … Flächen zusammenlegen'));
  const r = segMerge(T, { tau: opts.tau ?? 1.3, bend: T.bendCoarse, patches: opts.patches ?? 3000, minFrac: opts.minFrac ?? 0.006, bendW: 20 });
  // per part: centre, start face (deepest inside, for the cross-check) and quality (mean crease strength at the
  // boundary)
  const nT = T.nT, n = r.parts.length + 1, cen = Array.from({ length: n }, () => [0, 0, 0]), q = new Float64Array(n), l = new Float64Array(n);
  for (let f = 0; f < nT; f++) { const id = r.owner[f]; for (let j = 0; j < 3; j++) cen[id][j] += T.area[f] * T.cen[f * 3 + j]; }
  for (let e = 0; e < T.edgeA.length; e++) { const a = r.owner[T.edgeA[e]], b = r.owner[T.edgeB[e]]; if (a === b) continue; const w = T.edgeW[e], c = w * Math.max(0, T.bendCoarse[e]); q[a] += c; l[a] += w; q[b] += c; l[b] += w; }
  const parts = r.parts.map((p) => { const c = cen[p.id].map((v) => v / p.area); return { ...p, center: c, score: +(l[p.id] ? -q[p.id] / l[p.id] : 0).toFixed(4), seed: -1 }; });
  const bd = parts.map(() => Infinity);
  for (let f = 0; f < nT; f++) { const id = r.owner[f]; if (!id) continue; const c = parts[id - 1].center; const d = (T.cen[f * 3] - c[0]) ** 2 + (T.cen[f * 3 + 1] - c[1]) ** 2 + (T.cen[f * 3 + 2] - c[2]) ** 2; if (d < bd[id - 1]) { bd[id - 1] = d; parts[id - 1].seed = f; } }
  return { owner: r.owner, parts, tried: r.tried };
}
function segMerge(T, o = {}) {
  const nT = T.nT, K = o.patches ?? 3000, tau = o.tau ?? 0.35;
  const C = T.cen, eA = T.edgeA, eB = T.edgeB, eW = T.edgeW, eBend = o.bend || T.edgeBend, nE = eA.length;
  const hk = [], hv = []; // simple binary heap
  const push = (k, v) => { hk.push(k); hv.push(v); let i = hk.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (hk[p] <= hk[i]) break; [hk[p], hk[i]] = [hk[i], hk[p]]; [hv[p], hv[i]] = [hv[i], hv[p]]; i = p; } };
  const pop = () => { const k = hk[0], v = hv[0], lk = hk.pop(), lv = hv.pop(); if (hk.length) { hk[0] = lk; hv[0] = lv; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < hk.length && hk[l] < hk[m]) m = l; if (r < hk.length && hk[r] < hk[m]) m = r; if (m === i) break; [hk[m], hk[i]] = [hk[i], hk[m]]; [hv[m], hv[i]] = [hv[i], hv[m]]; i = m; } } return [k, v]; };
  // 1) Small regions: seeds on a grid (per cell the triangle closest to the cell centre, cell size from the
  // surface area), then growth with crease costs. Independent of the detail level, cached per surface.
  const ck = (o.bend ? 'b' : 'e') + K + ':' + (o.bendW ?? 20);
  let lab, seeds;
  if (T.segPatch && T.segPatch.key === ck) ({ lab, n: seeds } = T.segPatch);
  else {
    let A = 0; for (let g = 0; g < nT; g++) A += T.area[g];
    const cs = Math.sqrt(A / K), cell = new Map();
    for (let g = 0; g < nT; g++) {
      const x = C[g * 3] / cs, y = C[g * 3 + 1] / cs, z = C[g * 3 + 2] / cs, ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
      const key = ix + ',' + iy + ',' + iz, d = (x - ix - 0.5) ** 2 + (y - iy - 0.5) ** 2 + (z - iz - 0.5) ** 2, c = cell.get(key);
      if (!c || d < c[1]) cell.set(key, [g, d]);
    }
    const sl = [...cell.values()].map((c) => c[0]).sort((a, b) => a - b);
    lab = new Int32Array(nT).fill(-1); const dist = new Float64Array(nT).fill(Infinity);
    sl.forEach((sd, i) => { dist[sd] = 0; lab[sd] = i; push(0, sd); });
    const cost = new Float64Array(nE); for (let e = 0; e < nE; e++) cost[e] = eW[e] * (1 + (o.bendW ?? 20) * Math.max(0, eBend[e]));
    while (hk.length) {
      const [dd, x] = pop(); if (dd > dist[x]) continue;
      for (let k = 0; k < 3; k++) { const g = T.nbr[x * 3 + k]; if (g < 0) continue; const e = T.nbrEdge[x * 3 + k]; const nd = dd + (e >= 0 ? cost[e] : 1); if (nd < dist[g]) { dist[g] = nd; lab[g] = lab[x]; push(nd, g); } }
    }
    for (let g = 0; g < nT; g++) if (lab[g] < 0) lab[g] = 0; // separated pieces without a seed
    seeds = sl.length;
    T.segPatch = { key: ck, lab, n: seeds };
  }
  // 2) Region adjacency: boundary length L, crease sum Q (valleys only), area
  const n = seeds, area = new Float64Array(n), sdfS = new Float64Array(n);
  for (let g = 0; g < nT; g++) { area[lab[g]] += T.area[g]; if (o.sdf && Number.isFinite(o.sdf[g])) sdfS[lab[g]] += T.area[g] * o.sdf[g]; }
  const adj = Array.from({ length: n }, () => new Map()); // j -> [L, Q]
  for (let e = 0; e < nE; e++) {
    const a = lab[eA[e]], b = lab[eB[e]]; if (a === b) continue;
    const q = eW[e] * Math.max(0, eBend[e]);
    let m = adj[a].get(b); if (!m) { m = [0, 0]; adj[a].set(b, m); adj[b].set(a, m); }
    m[0] += eW[e]; m[1] += q;
  }
  // 3) Merge: weakest boundary first (mean crease strength Q/L), until all boundaries are stronger than tau
  const par = new Int32Array(n).map((_, i) => i), find = (x) => { while (par[x] !== x) { par[x] = par[par[x]]; x = par[x]; } return x; };
  hk.length = 0; hv.length = 0;
  const alpha = o.alpha ?? 0;
  // Volume parts as barriers: regions of different volume parts are never merged
  const blk = new Int32Array(n).fill(-1); if (o.block) { const cnt = Array.from({ length: n }, () => new Map()); for (let g = 0; g < nT; g++) { const m = cnt[lab[g]]; m.set(o.block[g], (m.get(o.block[g]) || 0) + T.area[g]); } for (let i = 0; i < n; i++) { let b = -1, ba = -1; for (const [k, a] of cnt[i]) if (a > ba) { ba = a; b = k; } blk[i] = b; } }
  const score = (i, j, m) => (o.block && blk[i] !== blk[j] ? Infinity : 0) + m[1] / m[0] + (alpha ? alpha * Math.abs(sdfS[i] / area[i] - sdfS[j] / area[j]) : 0);
  // Boundaries carry their own version counter (m[2]): after a merge only the changed boundaries are re-queued,
  // not all neighbours of the large piece
  for (let i = 0; i < n; i++) for (const [j, m] of adj[i]) if (i < j) { m[2] = 0; push(score(i, j, m), [i, j, m, 0]); }
  while (hk.length) {
    const [s, [i, j, mm, mv]] = pop();
    if (s > tau) break;
    if (par[i] !== i || par[j] !== j || mm[2] !== mv || adj[i].get(j) !== mm) continue;
    const big = adj[i].size >= adj[j].size ? i : j, small = big === i ? j : i;
    par[small] = big; area[big] += area[small]; sdfS[big] += sdfS[small]; adj[big].delete(small);
    for (const [k, m] of adj[small]) {
      if (k === big) continue; adj[k].delete(small);
      let mb = adj[big].get(k);
      if (mb) { mb[0] += m[0]; mb[1] += m[1]; mb[2] = (mb[2] || 0) + 1; } else { mb = m; mb[2] = (mb[2] || 0) + 1; adj[big].set(k, mb); adj[k].set(big, mb); }
      push(score(big, k, mb), big < k ? [big, k, mb, mb[2]] : [k, big, mb, mb[2]]);
    }
    adj[small] = new Map();
  }
  // 4) Result: pieces numbered by area; pieces that are too small go to the neighbour with the longest shared
  // boundary
  let tot = 0; for (let g = 0; g < nT; g++) tot += T.area[g];
  const roots = [...new Set(Array.from({ length: n }, (_, i) => find(i)))].sort((a, b) => area[b] - area[a]);
  const minA = (o.minFrac ?? 0.003) * tot;
  for (const r of roots.slice().reverse()) { if (area[r] >= minA || par[r] !== r) continue; let best = -1, bl = -1; for (const [k, m] of adj[r]) if (m[0] > bl && find(k) !== r) { bl = m[0]; best = find(k); } if (best >= 0) { par[r] = best; area[best] += area[r]; for (const [k, m] of adj[r]) { if (find(k) === best) continue; let mb = adj[best].get(k); if (mb) { mb[0] += m[0]; mb[1] += m[1]; } else { mb = [m[0], m[1]]; adj[best].set(k, mb); adj[k].set(best, mb); } } } }
  const fin = [...new Set(Array.from({ length: n }, (_, i) => find(i)))].sort((a, b) => area[b] - area[a]);
  // Every piece is a part (labels from 1), so no area is left uncoloured or unclickable.
  const id = new Map(fin.map((r, i) => [r, i + 1]));
  const owner = new Uint16Array(nT); for (let g = 0; g < nT; g++) owner[g] = id.get(find(lab[g]));
  const parts = fin.map((r, i) => ({ id: i + 1, area: area[r], frac: area[r] / tot }));
  return { owner, parts, tried: n };
}

function smoothBend(T, iters = 15) {
  const nT = T.nT; let N = Float32Array.from(T.nrm);
  for (let it = 0; it < iters; it++) {
    const M = new Float32Array(nT * 3);
    for (let f = 0; f < nT; f++) {
      let x = N[f * 3] * T.area[f], y = N[f * 3 + 1] * T.area[f], z = N[f * 3 + 2] * T.area[f];
      for (let k = 0; k < 3; k++) { const g = T.nbr[f * 3 + k]; if (g < 0) continue; x += N[g * 3] * T.area[g]; y += N[g * 3 + 1] * T.area[g]; z += N[g * 3 + 2] * T.area[g]; }
      const l = Math.hypot(x, y, z) || 1; M[f * 3] = x / l; M[f * 3 + 1] = y / l; M[f * 3 + 2] = z / l;
    }
    N = M;
  }
  const A = T.edgeA, B = T.edgeB, nE = A.length, out = new Float64Array(nE), cen = T.cen, H = T.refH;
  for (let e = 0; e < nE; e++) {
    const i = A[e] * 3, j = B[e] * 3; const dx = cen[j] - cen[i], dy = cen[j + 1] - cen[i + 1], dz = cen[j + 2] - cen[i + 2];
    const dist = Math.hypot(dx, dy, dz) || 1e-9; const c = N[i] * N[j] + N[i + 1] * N[j + 1] + N[i + 2] * N[j + 2];
    const th = Math.acos(Math.max(-1, Math.min(1, c))); const concave = (N[i] - N[j]) * dx + (N[i + 1] - N[j + 1]) * dy + (N[i + 2] - N[j + 2]) * dz >= 0;
    const curv = Math.min(3, (th / dist) * H); out[e] = concave ? curv : -curv;
  }
  return out;
}

// Grid for "point inside the model?" (ray upward): triangles per cell of the top view (also used in the worker)
export function buildInsideGrid(P, I) {
  const nT = I ? I.length / 3 : P.length / 9;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < P.length; i += 3) { if (P[i] < x0) x0 = P[i]; if (P[i] > x1) x1 = P[i]; if (P[i + 1] < y0) y0 = P[i + 1]; if (P[i + 1] > y1) y1 = P[i + 1]; }
  const G = Math.max(8, Math.min(1024, Math.ceil(Math.sqrt(nT / 6))));
  const sx = (x1 - x0) / G || 1, sy = (y1 - y0) / G || 1;
  const vid = (t, k) => (I ? I[t * 3 + k] : t * 3 + k);
  const cnt = new Uint32Array(G * G + 1);
  const sp = new Int32Array(4);
  const span = (t) => { let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity; for (let k = 0; k < 3; k++) { const v = vid(t, k); a = Math.min(a, P[v * 3]); b = Math.max(b, P[v * 3]); c = Math.min(c, P[v * 3 + 1]); d = Math.max(d, P[v * 3 + 1]); }
    sp[0] = Math.max(0, Math.floor((a - x0) / sx)); sp[1] = Math.min(G - 1, Math.floor((b - x0) / sx)); sp[2] = Math.max(0, Math.floor((c - y0) / sy)); sp[3] = Math.min(G - 1, Math.floor((d - y0) / sy)); return sp; };
  for (let t = 0; t < nT; t++) { const [i0, i1, j0, j1] = span(t); for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) cnt[j * G + i + 1]++; }
  for (let c = 0; c < G * G; c++) cnt[c + 1] += cnt[c];
  const fill = cnt.slice(0, G * G), list = new Uint32Array(cnt[G * G]);
  for (let t = 0; t < nT; t++) { const [i0, i1, j0, j1] = span(t); for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) list[fill[j * G + i]++] = t; }
  return { G, x0, y0, sx, sy, start: cnt, list };
}

// ---------- Magic wand line to path ----------
// A selection made with the magic wand ends in a line along triangle edges that wavers with every bump of the
// surface. smoothContour turns such a closed line (points P on the surface of T) into a calm curve: the line is
// resampled evenly, corners are found on the scale of the smoothing (sharp bends of the contour, not single jags),
// the stretches between corners are smoothed with their ends held fixed, every point stays within maxDev of the
// original line and is laid back onto the surface.
// o.sigma: smoothing length (mm), o.maxDev: largest shift (mm), o.cornerDeg: bend that counts as a corner,
// o.cornerScale: corners are measured over this many smoothing lengths (default 1),
// o.fixed: points that must stay where they are (set by hand). Returns { dense, normals, corners, fixed, dev }
// with corners and fixed as indices into dense.
export function smoothContour(T, P, o = {}) {
  const n0 = P.length; if (n0 < 4) return null;
  let perim = 0; for (let i = 0; i < n0; i++) perim += len(sub(P[(i + 1) % n0], P[i]));
  if (!(perim > 0)) return null;
  const sigma = Math.max(0, o.sigma ?? 0.02 * perim), maxDev = o.maxDev ?? sigma, cornerDeg = o.cornerDeg ?? 60;
  const h0 = Math.max(perim / 6000, Math.min(sigma > 0 ? sigma / 8 : Infinity, perim / 128, 0.5 * (T.refLen || 0.5)));
  const N = Math.max(64, Math.ceil(perim / h0)), h = perim / N;
  const Q = [];
  { let i = 0, acc = 0, segL = len(sub(P[1 % n0], P[0]));
    for (let k = 0; k < N; k++) {
      const s = k * h;
      while (acc + segL < s && i < n0 - 1) { acc += segL; i++; segL = len(sub(P[(i + 1) % n0], P[i])); }
      const u = segL > 0 ? Math.min(1, Math.max(0, (s - acc) / segL)) : 0;
      Q.push(add(P[i], mul(sub(P[(i + 1) % n0], P[i]), u)));
    } }
  const wrap = (i) => ((i % N) + N) % N, at = (i) => Q[wrap(i)];
  // corners: bend between the chords over one smoothing length before and after, local maxima only
  const k = Math.max(2, Math.round(Math.max(sigma * (o.cornerScale || 1), 2 * h) / h)), bend = new Float64Array(N);
  for (let i = 0; i < N; i++) { const a = norm(sub(at(i), at(i - k))), b = norm(sub(at(i + k), at(i))); bend[i] = Math.acos(Math.max(-1, Math.min(1, dot(a, b)))) * 180 / Math.PI; }
  const corners = [];
  for (let i = 0; i < N; i++) {
    if (bend[i] < cornerDeg) continue;
    let top = true;
    for (let j = -k; j <= k && top; j++) { if (!j) continue; const b = bend[wrap(i + j)]; if (b > bend[i] || (b === bend[i] && j < 0)) top = false; }
    if (top) corners.push(i);
  }
  // points set by hand: the nearest sample takes their exact position and is held
  const fixedIdx = [];
  for (const f of o.fixed || []) {
    let bi = 0, bd = Infinity; for (let i = 0; i < N; i++) { const d = len(sub(Q[i], f)); if (d < bd) { bd = d; bi = i; } }
    Q[bi] = f.slice(); fixedIdx.push(bi);
  }
  const hold = new Uint8Array(N); for (const c of corners) hold[c] = 1; for (const c of fixedIdx) hold[c] = 1;
  // smoothing: repeated averaging with the neighbours (a Gaussian of width sigma after about 2 (sigma/h)^2 passes)
  let X = Q.map((q) => q.slice()), Y = Q.map((q) => q.slice());
  const passes = sigma > 0 ? Math.min(6000, Math.ceil(2 * (sigma / h) ** 2)) : 0;
  for (let it = 0; it < passes; it++) {
    for (let i = 0; i < N; i++) {
      if (hold[i]) { Y[i] = X[i]; continue; }
      const a = X[wrap(i - 1)], b = X[wrap(i + 1)], c = X[i];
      Y[i] = [0.5 * c[0] + 0.25 * (a[0] + b[0]), 0.5 * c[1] + 0.25 * (a[1] + b[1]), 0.5 * c[2] + 0.25 * (a[2] + b[2])];
    }
    [X, Y] = [Y, X];
  }
  for (let i = 0; i < N; i++) { const d = sub(X[i], Q[i]), l = len(d); if (l > maxDev) X[i] = add(Q[i], mul(d, maxDev / l)); }
  const proj = surfaceProjector(T, Q, maxDev + 4 * (T.refLen || 0.5));
  const normals = [], dense = X.map((p, i) => { if (hold[i]) { const r = proj(p); normals.push(r.n); return p; } const r = proj(p); normals.push(r.n); return r.x; });
  let dev = 0; for (let i = 0; i < N; i += Math.max(1, N >> 9)) dev = Math.max(dev, distToPolyline(dense[i], P));
  return { dense, normals, corners, fixed: fixedIdx, dev, sigma, perim };
}
// Catmull-Rom curve (centripetal) from b to c with the neighbours a and d; a sharp end runs straight towards the
// other end instead of bending round.
export function curvePoint(a, b, c, d, t, sharpB = false, sharpC = false) {
  if (sharpB || !a) a = sub(mul(b, 2), c);
  if (sharpC || !d) d = sub(mul(c, 2), b);
  const tj = (p, q) => Math.sqrt(Math.max(1e-12, len(sub(q, p))));
  const t0 = 0, t1 = t0 + tj(a, b), t2 = t1 + tj(b, c), t3 = t2 + tj(c, d), u = t1 + (t2 - t1) * t;
  const L = (p, q, ta, tb) => add(mul(p, (tb - u) / (tb - ta)), mul(q, (u - ta) / (tb - ta)));
  const A1 = L(a, b, t0, t1), A2 = L(b, c, t1, t2), A3 = L(c, d, t2, t3);
  const B1 = L(A1, A2, t0, t2), B2 = L(A2, A3, t1, t3);
  return L(B1, B2, t1, t2);
}
// Smoothing settings from the slider (0..100, 50 = default) and the size of the line
// The smoothing length grows with the mesh edge (on a short line at most a twentieth of its length): on a coarse
// mesh the selection border has steps of single triangles, and a shorter smoothing would keep each step as a
// corner. On such meshes corners are measured over two smoothing lengths for the same reason.
export function wandPathOpts(strength, perim, refLen) {
  const s0 = Math.min(Math.max(1.0, 1.5 * refLen), Math.max(0.02 * perim, Math.min(1.5 * refLen, 0.05 * perim)));
  const sigma = (strength / 50) * s0;
  return { sigma, maxDev: 0.8 * sigma + 0.5 * refLen, cornerDeg: 60, cornerScale: 1.5 * refLen > 1 ? 2 : 1, tol: Math.max(0.12 * s0, 0.4 * refLen) };
}
// Most points per converted line
const WAND_MAX_PTS = 240;
// Largest gap between a straight stroke and the smoothed line, as a share of the smoothing tolerance
const WAND_CHORD_TOL = 0.5;
// Points of a path converted from a separation line P (magic wand "In Pfad umwandeln"): the line smoothed, then
// the fewest points whose straight strokes stay within the tolerance; points closer than 1.5 mesh edges are thinned
// out where the strokes still fit. On coarse meshes (1.5 mesh edges over 1 mm) the smoothing grows with the mesh,
// corners are judged over a longer stretch and the thinning may use the full tolerance, so the steps of single
// triangles do not each become a point; on finer meshes the conversion stays practically as it was. fixed: points
// that must stay (set by hand). Returns { c, an } (smoothContour, contourAnchors) or null.
export function wandPathLine(T, P, strength, fixed = []) {
  let perim = 0; for (let i = 0; i < P.length; i++) perim += len(sub(P[(i + 1) % P.length], P[i]));
  const r = T.refLen || 0.5, o = wandPathOpts(strength, perim, r);
  const c = smoothContour(T, P, { ...o, fixed }); if (!c) return null;
  const an = contourAnchors(c, WAND_CHORD_TOL * o.tol, WAND_MAX_PTS, true, { gap: 1.5 * r, tol: (1.5 * r > 1 ? 1 : WAND_CHORD_TOL) * o.tol });
  return { c, an };
}
// The fewest anchors whose curve stays within tol of the smooth line: corners and held points are always
// anchors; then the point of the largest gap is added until every stretch fits. Returns sorted indices into dense
// and the set of sharp ones.
// chord: the path between two anchors is a straight stroke (no curve through the neighbours), so anchors are
// added until every stroke stays within tol of the line. merge { gap, tol }: then anchors closer than gap are
// thinned out where the stroke over them stays within tol (chord only)
export function contourAnchors(c, tol, maxN = 80, chord = false, merge = null) {
  const D = c.dense, N = D.length, sharp = new Set(c.corners), keep = new Set([...c.corners, ...c.fixed]);
  if (keep.size < 4) { const k0 = keep.size ? Math.min(...keep) : 0; for (let j = 0; j < 4; j++) keep.add((k0 + Math.round((j * N) / 4)) % N); }
  const minGap = Math.max(2, Math.floor(N / (4 * maxN)));
  for (let round = 0; round < maxN; round++) {
    const A = [...keep].sort((x, y) => x - y), m = A.length;
    let worst = null;
    for (let j = 0; j < m; j++) {
      const i0 = A[j], i1 = j + 1 < m ? A[j + 1] : A[0] + N, ia = A[(j - 1 + m) % m], id = A[(j + 2) % m];
      const span = i1 - i0; if (span < 2 * minGap) continue;
      const pa = D[ia], pb = D[i0], pc = D[i1 % N], pd = D[id];
      // curve samples, then for every dense point the distance along the surface to the sampled curve
      const S = []; const ns = Math.min(64, Math.max(8, span));
      for (let s = 0; s <= ns; s++) S.push(chord ? add(pb, mul(sub(pc, pb), s / ns)) : curvePoint(pa, pb, pc, pd, s / ns, sharp.has(i0), sharp.has(i1 % N)));
      for (let i = i0 + minGap; i <= i1 - minGap; i++) {
        const p = D[i % N], nn = c.normals[i % N]; let bd = Infinity;
        for (let s = 0; s < ns; s++) bd = Math.min(bd, gapAlongSurface(p, S[s], S[s + 1], nn));
        if (bd > tol && (!worst || bd > worst.d)) worst = { d: bd, i: i % N };
      }
    }
    if (!worst || keep.size >= maxN) break;
    keep.add(worst.i);
  }
  let idx = [...keep].sort((x, y) => x - y);
  if (merge && chord) idx = mergeAnchors(D, idx, new Set(c.fixed), merge.gap, merge.tol);
  return { idx, sharp };
}
// Anchors closer than gap are thinned out, closest pair first: an anchor goes when the straight stroke over it
// still stays within tol of the line. Held points stay. On a coarse mesh the line keeps steps of single triangles
// that would otherwise each get an anchor.
function mergeAnchors(D, idx, held, gap, tol) {
  const N = D.length;
  const fits = (i0, i1) => { const span = (((i1 - i0) % N) + N) % N; for (let k = 1; k < span; k++) if (gapAlongSurface(D[(i0 + k) % N], D[i0], D[i1], null) > tol) return false; return true; };
  for (;;) {
    const m = idx.length; if (m <= 4) return idx;
    let best = -1, bd = Infinity;
    for (let j = 0; j < m; j++) {
      if (held.has(idx[j])) continue;
      const prev = idx[(j - 1 + m) % m], next = idx[(j + 1) % m], d = Math.min(len(sub(D[idx[j]], D[prev])), len(sub(D[idx[j]], D[next])));
      if (d < gap && d < bd && fits(prev, next)) { bd = d; best = j; }
    }
    if (best < 0) return idx;
    idx = idx.filter((_, k) => k !== best);
  }
}
function gapAlongSurface(p, a, b, n) {
  const ab = sub(b, a), t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / (dot(ab, ab) || 1e-30)));
  const e = sub(p, add(a, mul(ab, t))); return n ? len(sub(e, mul(n, dot(e, n)))) : len(e);
}
function distToPolyline(p, P) { let d = Infinity; for (let i = 0; i < P.length; i++) { const a = P[i], ab = sub(P[(i + 1) % P.length], a), t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / (dot(ab, ab) || 1e-30))); d = Math.min(d, len(sub(p, add(a, mul(ab, t))))); } return d; }
// Closest point on the surface for points near the line Q: the faces within reach of Q are put into a grid once,
// a query checks the faces of its cell and the cells around it. Returns { x, n } (point, face normal).
function surfaceProjector(T, Q, reach) {
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (const q of Q) for (let c = 0; c < 3; c++) { mn[c] = Math.min(mn[c], q[c] - reach); mx[c] = Math.max(mx[c], q[c] + reach); }
  const cell = Math.max(reach / 2, 1e-4), grid = new Map(), key = (x, y, z) => x + ',' + y + ',' + z;
  const ci = (p) => [0, 1, 2].map((c) => Math.floor((p[c] - mn[c]) / cell));
  const P = (v) => [T.pos[v * 3], T.pos[v * 3 + 1], T.pos[v * 3 + 2]];
  for (let f = 0; f < T.nT; f++) {
    const a = P(T.tri[f * 3]), b = P(T.tri[f * 3 + 1]), c = P(T.tri[f * 3 + 2]);
    const lo = [0, 1, 2].map((k) => Math.min(a[k], b[k], c[k])), hi = [0, 1, 2].map((k) => Math.max(a[k], b[k], c[k]));
    if (lo.some((v, k) => v > mx[k]) || hi.some((v, k) => v < mn[k])) continue;
    const i0 = ci(lo), i1 = ci(hi);
    for (let x = i0[0]; x <= i1[0]; x++) for (let y = i0[1]; y <= i1[1]; y++) for (let z = i0[2]; z <= i1[2]; z++) { const kk = key(x, y, z); let l = grid.get(kk); if (!l) grid.set(kk, (l = [])); l.push(f); }
  }
  return (p) => {
    const [x0, y0, z0] = ci(p); let best = null, bd = Infinity, bf = -1;
    for (let x = x0 - 1; x <= x0 + 1; x++) for (let y = y0 - 1; y <= y0 + 1; y++) for (let z = z0 - 1; z <= z0 + 1; z++) {
      for (const f of grid.get(key(x, y, z)) || []) { const r = closestOnTri(p, P(T.tri[f * 3]), P(T.tri[f * 3 + 1]), P(T.tri[f * 3 + 2])); if (r && r.d < bd) { bd = r.d; best = r.x; bf = f; } }
    }
    if (!best) return { x: p, n: null };
    const a = P(T.tri[bf * 3]);
    return { x: best, n: norm(cross(sub(P(T.tri[bf * 3 + 1]), a), sub(P(T.tri[bf * 3 + 2]), a))) };
  };
}
// Closest point on the surface near vertex v0 (walks to the nearest vertex, then checks the faces around it and
// their neighbours). Returns { x, v } (point, nearest vertex).
export function projectNear(T, p, v0) {
  const VF = vertexFaces(T), d2 = (v) => (T.pos[v * 3] - p[0]) ** 2 + (T.pos[v * 3 + 1] - p[1]) ** 2 + (T.pos[v * 3 + 2] - p[2]) ** 2;
  let b = v0, bd = d2(v0);
  for (let step = 0; step < 400; step++) {
    let moved = false;
    for (let i = VF.off[b]; i < VF.off[b + 1]; i++) { const f = VF.f[i]; for (let k = 0; k < 3; k++) { const v = T.tri[f * 3 + k], d = d2(v); if (d < bd) { bd = d; b = v; moved = true; } } }
    if (!moved) break;
  }
  const faces = new Set();
  for (let i = VF.off[b]; i < VF.off[b + 1]; i++) { const f = VF.f[i]; faces.add(f); for (let k = 0; k < 3; k++) { const g = T.nbr[f * 3 + k]; if (g >= 0) faces.add(g); } }
  const P = (v) => [T.pos[v * 3], T.pos[v * 3 + 1], T.pos[v * 3 + 2]];
  let best = null, bdd = Infinity;
  for (const f of faces) { const r = closestOnTri(p, P(T.tri[f * 3]), P(T.tri[f * 3 + 1]), P(T.tri[f * 3 + 2])); if (r && r.d < bdd) { bdd = r.d; best = r.x; } }
  return { x: best || P(b), v: b };
}
// Depth of the wall that starts a cap into the material (mm), doubled where the film still runs through the selection
const COLLAR_DEPTH = 2;
// Selected surface (mm²) at least DEEP_BELOW below the plain film that makes a cap start with a wall
const COLLAR_MIN_AREA = 1;
// Share of the line's diameter that the wall may reach at most when 2 mm are not enough
const COLLAR_SHARE = 0.06;
// Cap for a line whose soap film would run through the selected surface. The line is moved into the material along
// one axis (the mean plane normal of the line, pointing into the material), so the part comes out in one straight
// direction like an insert, and a soap film spans the moved line. The wall is at most depth deep and at most half
// the free material along the axis, never deeper than the shallowest spot nearby along the line and smoothed, and
// leans towards the inside of the line by the insert draft. Returns the wall and film triangles and the film alone.
function collarWall(T, R, Q, N0, depthMax, extraVerts) {
  const n = Q.length, vn = T.vn || (T.vn = vertexNormals(T));
  const arc = [0]; for (let i = 1; i < n; i++) arc.push(arc[i - 1] + len(sub(Q[i], Q[i - 1])));
  const Ltot = arc[n - 1] + len(sub(Q[0], Q[n - 1])), W = Math.max(1, depthMax / 2);
  const near = (i, f) => { for (let j = 0; j < n; j++) { let d = Math.abs(arc[j] - arc[i]); d = Math.min(d, Ltot - d); if (d <= W) f(j); } };
  // surface normals along the line, smoothed over W
  const sm = Q.map((q, i) => { let a = [0, 0, 0]; near(i, (j) => { const v = R[j]; a = add(a, [vn[v * 3], vn[v * 3 + 1], vn[v * 3 + 2]]); }); return norm(a); });
  let into = [0, 0, 0]; for (const m of sm) into = sub(into, m);
  const ax = dot(into, N0) >= 0 ? N0 : mul(N0, -1);
  // free material along the axis from every line point: the first crossing of the surface
  const reach = 2 * depthMax + 0.5, G = Math.max(0.6, depthMax / 4);
  const lo = [0, 1, 2].map((k) => Math.min(...Q.map((q) => q[k])) - reach), hi = [0, 1, 2].map((k) => Math.max(...Q.map((q) => q[k])) + reach);
  const grid = new Map(), gk = (i, j, k) => i + ',' + j + ',' + k, V = (f, k) => { const v = T.tri[f * 3 + k] * 3; return [T.pos[v], T.pos[v + 1], T.pos[v + 2]]; };
  for (let f = 0; f < T.nT; f++) {
    const a = V(f, 0), b = V(f, 1), c = V(f, 2), mn = [0, 1, 2].map((k) => Math.min(a[k], b[k], c[k])), mx = [0, 1, 2].map((k) => Math.max(a[k], b[k], c[k]));
    if (mx.some((x, k) => x < lo[k]) || mn.some((x, k) => x > hi[k])) continue;
    for (let i = Math.floor(mn[0] / G); i <= Math.floor(mx[0] / G); i++) for (let j = Math.floor(mn[1] / G); j <= Math.floor(mx[1] / G); j++) for (let k = Math.floor(mn[2] / G); k <= Math.floor(mx[2] / G); k++) { const key = gk(i, j, k); let L = grid.get(key); if (!L) grid.set(key, (L = [])); L.push(f); }
  }
  const rayHit = (o, d, maxT) => {
    let best = maxT; const seen = new Set();
    for (let t = 0; t <= maxT + G; t += G * 0.5) {
      const p = add(o, mul(d, t)), L = grid.get(gk(Math.floor(p[0] / G), Math.floor(p[1] / G), Math.floor(p[2] / G))); if (!L) continue;
      for (const f of L) {
        if (seen.has(f)) continue; seen.add(f);
        const A0 = V(f, 0), e1 = sub(V(f, 1), A0), e2 = sub(V(f, 2), A0), h = cross(d, e2), aa = dot(e1, h); if (Math.abs(aa) < 1e-12) continue;
        const ff = 1 / aa, sv = sub(o, A0), u = ff * dot(sv, h); if (u < 0 || u > 1) continue;
        const qv = cross(sv, e1), v = ff * dot(d, qv); if (v < 0 || u + v > 1) continue;
        const tt = ff * dot(e2, qv); if (tt > 1e-4 && tt < best) best = tt;
      }
      if (best < t - G) break;
    }
    return best;
  };
  // no wall where the surface does not face against the axis (the line runs along a side wall there)
  const raw = Q.map((q, i) => dot(ax, sm[i]) > -0.05 ? 0 : Math.min(depthMax, 0.5 * rayHit(add(q, mul(ax, 0.02)), ax, reach)));
  const dm = raw.map((x, i) => { let m = x; near(i, (j) => { m = Math.min(m, raw[j]); }); return m; });
  const depth = dm.map((x, i) => { let s0 = 0, c0 = 0; near(i, (j) => { s0 += dm[j]; c0++; }); return s0 / c0; });
  // draft: deeper in, the wall leans towards the inside of the line
  const a0 = Math.abs(ax[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], uu = norm(cross(ax, a0)), vv = cross(ax, uu);
  let ar = 0; for (let i = 0; i < n; i++) { const p = Q[i], q2 = Q[(i + 1) % n]; ar += dot(p, uu) * dot(q2, vv) - dot(q2, uu) * dot(p, vv); }
  const tg = Math.tan(COLLAR_DRAFT * Math.PI / 180);
  const C = Q.map((q, i) => {
    const t = sub(Q[(i + 1) % n], Q[(i + n - 1) % n]), tp = sub(t, mul(ax, dot(t, ax))), inl = norm(cross(ax, tp));
    return add(add(q, mul(ax, depth[i])), mul(ar > 0 ? inl : mul(inl, -1), depth[i] * tg));
  });
  const ids = C.map((p) => { const id = extraVerts.base + extraVerts.list.length; extraVerts.list.push(p); return id; });
  const tris = [];
  for (let i = 0; i < n; i++) { const j = (i + 1) % n; tris.push([R[i], R[j], ids[i]], [R[j], ids[j], ids[i]]); }
  const film = soapFilm(C, ids, extraVerts);
  tris.push(...film);
  return { tris, film };
}
const COLLAR_DRAFT = 5; // degrees, as for an insert
// Whether cap triangles cut through selected faces of the model away from the line (at least 3 crossings with
// faces farther than three triangle sizes from the line; faces sharing a vertex with the cap do not count)
function filmCrossesSelection(T, lab, tris, extra, loop) {
  const PV = (v) => v < extra.base ? [T.pos[v * 3], T.pos[v * 3 + 1], T.pos[v * 3 + 2]] : extra.list[v - extra.base];
  const cap = tris.map((t) => t.map(PV)); if (!cap.length || !lab) return false;
  const LP = loop.map((v) => [T.pos[v * 3], T.pos[v * 3 + 1], T.pos[v * 3 + 2]]), far = Math.max(0.5, 3 * (T.refLen || 0.2));
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const t of cap) for (const p of t) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p[k]); hi[k] = Math.max(hi[k], p[k]); }
  const G = Math.max(0.3, (T.refLen || 1) * 2), grid = new Map(), key = (i, j, k) => i + ',' + j + ',' + k;
  const V = (f, k) => { const v = T.tri[f * 3 + k] * 3; return [T.pos[v], T.pos[v + 1], T.pos[v + 2]]; };
  const cells = (mn, mx, fn) => { for (let i = Math.floor(mn[0] / G); i <= Math.floor(mx[0] / G); i++) for (let j = Math.floor(mn[1] / G); j <= Math.floor(mx[1] / G); j++) for (let k = Math.floor(mn[2] / G); k <= Math.floor(mx[2] / G); k++) fn(key(i, j, k)); };
  for (let f = 0; f < T.nT; f++) {
    if (!lab[f]) continue;
    const m = [V(f, 0), V(f, 1), V(f, 2)], mn = [0, 1, 2].map((k) => Math.min(m[0][k], m[1][k], m[2][k])), mx = [0, 1, 2].map((k) => Math.max(m[0][k], m[1][k], m[2][k]));
    if (mx.some((x, k) => x < lo[k]) || mn.some((x, k) => x > hi[k])) continue;
    cells(mn, mx, (kk) => { let L = grid.get(kk); if (!L) grid.set(kk, (L = [])); L.push(f); });
  }
  const segTri = (p, q, t) => {
    const e1 = sub(t[1], t[0]), e2 = sub(t[2], t[0]), d = sub(q, p), h = cross(d, e2), a = dot(e1, h); if (Math.abs(a) < 1e-12) return false;
    const f = 1 / a, s0 = sub(p, t[0]), u = f * dot(s0, h); if (u < 1e-6 || u > 1 - 1e-6) return false;
    const qq = cross(s0, e1), v = f * dot(d, qq); if (v < 1e-6 || u + v > 1 - 1e-6) return false;
    const tt = f * dot(e2, qq); return tt > 1e-6 && tt < 1 - 1e-6;
  };
  let hits = 0;
  for (let ti = 0; ti < cap.length; ti++) {
    const c = cap[ti], ids = tris[ti], seen = new Set();
    const mn = [0, 1, 2].map((k) => Math.min(c[0][k], c[1][k], c[2][k])), mx = [0, 1, 2].map((k) => Math.max(c[0][k], c[1][k], c[2][k]));
    let found = false;
    cells(mn, mx, (kk) => {
      const L = grid.get(kk); if (!L || found) return;
      for (const f of L) {
        if (seen.has(f)) continue; seen.add(f);
        if ([0, 1, 2].some((k) => ids.includes(T.tri[f * 3 + k]))) continue;
        const m = [V(f, 0), V(f, 1), V(f, 2)];
        let x = false; for (let e = 0; e < 3 && !x; e++) x = segTri(c[e], c[(e + 1) % 3], m) || segTri(m[e], m[(e + 1) % 3], c);
        if (!x) continue;
        const cc = [0, 1, 2].map((k) => (m[0][k] + m[1][k] + m[2][k]) / 3);
        if (LP.every((q) => len(sub(q, cc)) > far)) { found = true; break; }
      }
    });
    if (found && ++hits >= 3) return true;
  }
  return false;
}
// Whether a cut on the working mesh gave every selected face to the cut-off part: a selected face that turns up
// unchanged in the rest (the same three corners) belongs to a fold of the selection that the coarse mesh lost
export function loKeepsSelection(T, lab, rest, maxShare = 5e-4) {
  const m = rest && rest.getMesh ? rest.getMesh() : null; if (!m || !lab || !T.area) return true;
  const np = m.numProp, vp = m.vertProperties, tv = m.triVerts, kv = (x, y, z) => Math.round(x * 1e4) + ',' + Math.round(y * 1e4) + ',' + Math.round(z * 1e4);
  const ids = new Map(); for (let i = 0, v = 0; i < vp.length; i += np, v++) ids.set(kv(vp[i], vp[i + 1], vp[i + 2]), v);
  const faces = new Set(); for (let t = 0; t < tv.length; t += 3) faces.add([tv[t], tv[t + 1], tv[t + 2]].sort((a, b) => a - b).join(','));
  let tot = 0, lost = 0;
  for (let f = 0; f < T.nT; f++) {
    if (!lab[f]) continue;
    tot += T.area[f];
    const q = [0, 1, 2].map((k) => { const v = T.tri[f * 3 + k]; return ids.get(kv(T.pos[v * 3], T.pos[v * 3 + 1], T.pos[v * 3 + 2])); });
    if (q.some((x) => x === undefined)) continue;
    if (faces.has(q.sort((a, b) => a - b).join(','))) lost += T.area[f];
  }
  return !tot || lost / tot <= maxShare;
}
