// Connectors after a cut: find the cut faces shared by two finished parts and distribute connectors on them.
// Pure geometry without three.js, so it runs in the worker and in tests.

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const nrm = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

function triData(pos, tri, f) {
  const a = tri[f * 3] * 3, b = tri[f * 3 + 1] * 3, c = tri[f * 3 + 2] * 3;
  const A = [pos[a], pos[a + 1], pos[a + 2]], B = [pos[b], pos[b + 1], pos[b + 2]], Cc = [pos[c], pos[c + 1], pos[c + 2]];
  const n = cross(sub(B, A), sub(Cc, A));
  return { A, B, C: Cc, n, area: len(n) / 2 };
}
function bboxOf(pos) {
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3) for (let k = 0; k < 3; k++) { const v = pos[i + k]; if (v < mn[k]) mn[k] = v; if (v > mx[k]) mx[k] = v; }
  return { min: mn, max: mx };
}
// Squared distance point-triangle
export function pointTri2(p, A, B, C) {
  const ab = sub(B, A), ac = sub(C, A), ap = sub(p, A);
  const d1 = dot(ab, ap), d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return dot(ap, ap);
  const bp = sub(p, B), d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return dot(bp, bp);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); const q = sub(p, [A[0] + ab[0] * v, A[1] + ab[1] * v, A[2] + ab[2] * v]); return dot(q, q); }
  const cp = sub(p, C), d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return dot(cp, cp);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); const q = sub(p, [A[0] + ac[0] * w, A[1] + ac[1] * w, A[2] + ac[2] * w]); return dot(q, q); }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / (d4 - d3 + (d5 - d6)); const q = sub(p, [B[0] + (C[0] - B[0]) * w, B[1] + (C[1] - B[1]) * w, B[2] + (C[2] - B[2]) * w]); return dot(q, q); }
  const den = 1 / (va + vb + vc), v = vb * den, w = vc * den;
  const q = sub(p, [A[0] + ab[0] * v + ac[0] * w, A[1] + ab[1] * v + ac[1] * w, A[2] + ab[2] * v + ac[2] * w]);
  return dot(q, q);
}

// Triangles of A that lie flat against B (shared cut face, opposite normals).
// a, b: { pos: Float32Array, tri: Uint32Array }. Returns the list of triangle indices in A.
// gap: A may also lie up to this distance in front of B (clearance between an insert or stub and its pocket).
// dist (optional array): receives the distance to B for every returned triangle.
// Fast even with millions of triangles: only the overlap region is scanned, using a grid with numeric keys and
// no helper objects.
const median = (v) => { const s = Float64Array.from(v).sort(); return s.length ? s[s.length >> 1] : 0; };
export function findContact(a, b, tol = null, gap = 0, dist = null) {
  const ba = bboxOf(a.pos), bb = bboxOf(b.pos);
  const diag = Math.hypot(ba.max[0] - ba.min[0], ba.max[1] - ba.min[1], ba.max[2] - ba.min[2]);
  if (tol == null) tol = Math.max(0.01, diag * 1e-4);
  const reach = tol + gap;
  for (let k = 0; k < 3; k++) if (ba.min[k] > bb.max[k] + reach || bb.min[k] > ba.max[k] + reach) return [];
  const lo0 = Math.max(ba.min[0], bb.min[0]) - reach, lo1 = Math.max(ba.min[1], bb.min[1]) - reach, lo2 = Math.max(ba.min[2], bb.min[2]) - reach;
  const hi0 = Math.min(ba.max[0], bb.max[0]) + reach, hi1 = Math.min(ba.max[1], bb.max[1]) + reach, hi2 = Math.min(ba.max[2], bb.max[2]) + reach;
  const P = b.pos, T = b.tri, nB = T.length / 3;
  const cand = [], el = [];
  for (let f = 0; f < nB; f++) {
    const i = T[f * 3] * 3, j = T[f * 3 + 1] * 3, k = T[f * 3 + 2] * 3;
    if (Math.max(P[i], P[j], P[k]) < lo0 || Math.min(P[i], P[j], P[k]) > hi0) continue;
    if (Math.max(P[i + 1], P[j + 1], P[k + 1]) < lo1 || Math.min(P[i + 1], P[j + 1], P[k + 1]) > hi1) continue;
    if (Math.max(P[i + 2], P[j + 2], P[k + 2]) < lo2 || Math.min(P[i + 2], P[j + 2], P[k + 2]) > hi2) continue;
    cand.push(f); el.push(Math.hypot(P[j] - P[i], P[j + 1] - P[i + 1], P[j + 2] - P[i + 2]));
  }
  if (!cand.length) return [];
  // Cell size from the typical (median) edge length: a flat cut face is often made of a few very long triangles,
  // and a cell sized by the mean would put thousands of small triangles into each cell. Long triangles are
  // entered only into the cells near their plane.
  const cell = Math.max(reach * 4, median(el) * 2, Math.hypot(hi0 - lo0, hi1 - lo1, hi2 - lo2) / 400);
  const nrmB = new Float32Array(nB * 3);
  const grid = new Map();
  const hk = (x, y, z) => ((x * 73856093) ^ (y * 19349663) ^ (z * 83492791)) | 0;
  const q = [0, 0, 0], tA = [0, 0, 0], tB = [0, 0, 0], tC = [0, 0, 0];
  for (const f of cand) {
    const i = T[f * 3] * 3, j = T[f * 3 + 1] * 3, k = T[f * 3 + 2] * 3;
    const ux = P[j] - P[i], uy = P[j + 1] - P[i + 1], uz = P[j + 2] - P[i + 2], vx = P[k] - P[i], vy = P[k + 1] - P[i + 1], vz = P[k + 2] - P[i + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; const l = Math.hypot(nx, ny, nz); if (l < 1e-12) continue;
    nrmB[f * 3] = nx / l; nrmB[f * 3 + 1] = ny / l; nrmB[f * 3 + 2] = nz / l;
    const x0 = Math.floor((Math.min(P[i], P[j], P[k]) - reach) / cell), x1 = Math.floor((Math.max(P[i], P[j], P[k]) + reach) / cell);
    const y0 = Math.floor((Math.min(P[i + 1], P[j + 1], P[k + 1]) - reach) / cell), y1 = Math.floor((Math.max(P[i + 1], P[j + 1], P[k + 1]) + reach) / cell);
    const z0 = Math.floor((Math.min(P[i + 2], P[j + 2], P[k + 2]) - reach) / cell), z1 = Math.floor((Math.max(P[i + 2], P[j + 2], P[k + 2]) + reach) / cell);
    const many = (x1 - x0 + 1) * (y1 - y0 + 1) * (z1 - z0 + 1) > 27, pd = P[i] * nrmB[f * 3] + P[i + 1] * nrmB[f * 3 + 1] + P[i + 2] * nrmB[f * 3 + 2], lim = cell * 0.87 + reach;
    if (many) { tA[0] = P[i]; tA[1] = P[i + 1]; tA[2] = P[i + 2]; tB[0] = P[j]; tB[1] = P[j + 1]; tB[2] = P[j + 2]; tC[0] = P[k]; tC[1] = P[k + 1]; tC[2] = P[k + 2]; }
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) {
      if (many) {
        q[0] = (x + 0.5) * cell; q[1] = (y + 0.5) * cell; q[2] = (z + 0.5) * cell;
        if (Math.abs(q[0] * nrmB[f * 3] + q[1] * nrmB[f * 3 + 1] + q[2] * nrmB[f * 3 + 2] - pd) > lim) continue;
        if (pointTri2(q, tA, tB, tC) > lim * lim) continue;
      }
      const kk = hk(x, y, z); let L = grid.get(kk); if (!L) grid.set(kk, (L = [])); L.push(f);
    }
  }
  const Q = a.pos, U = a.tri, nA = U.length / 3, out = [], t2 = reach * reach;
  const c = [0, 0, 0];
  for (let f = 0; f < nA; f++) {
    const i = U[f * 3] * 3, j = U[f * 3 + 1] * 3, k = U[f * 3 + 2] * 3;
    const cx = (Q[i] + Q[j] + Q[k]) / 3; if (cx < lo0 || cx > hi0) continue;
    const cy = (Q[i + 1] + Q[j + 1] + Q[k + 1]) / 3; if (cy < lo1 || cy > hi1) continue;
    const cz = (Q[i + 2] + Q[j + 2] + Q[k + 2]) / 3; if (cz < lo2 || cz > hi2) continue;
    const L = grid.get(hk(Math.floor(cx / cell), Math.floor(cy / cell), Math.floor(cz / cell))); if (!L) continue;
    const ux = Q[j] - Q[i], uy = Q[j + 1] - Q[i + 1], uz = Q[j + 2] - Q[i + 2], vx = Q[k] - Q[i], vy = Q[k + 1] - Q[i + 1], vz = Q[k + 2] - Q[i + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; const l = Math.hypot(nx, ny, nz); if (l < 1e-12) continue;
    nx /= l; ny /= l; nz /= l;
    c[0] = cx; c[1] = cy; c[2] = cz;
    for (const g of L) {
      if (nx * nrmB[g * 3] + ny * nrmB[g * 3 + 1] + nz * nrmB[g * 3 + 2] > -0.9) continue;
      const p0 = T[g * 3] * 3;
      const pd = (cx - P[p0]) * nrmB[g * 3] + (cy - P[p0 + 1]) * nrmB[g * 3 + 1] + (cz - P[p0 + 2]) * nrmB[g * 3 + 2];
      if (pd > reach || pd < -tol) continue; // A lies on or in front of B's face (B's normal points out of B)
      const p1 = T[g * 3 + 1] * 3, p2 = T[g * 3 + 2] * 3;
      if (pointTri2(c, [P[p0], P[p0 + 1], P[p0 + 2]], [P[p1], P[p1 + 1], P[p1 + 2]], [P[p2], P[p2 + 1], P[p2 + 2]]) <= t2) { out.push(f); if (dist) dist.push(Math.max(0, pd)); break; }
    }
  }
  return out;
}

// Largest gap between two parts that still counts as a shared cut face: inserts and stubs sit in their pocket
// with the clearance of the material (usually 0.1-0.3 mm) all around, so they never touch it exactly.
export const SEAM_GAP = 0.6;
// Cut faces of A towards B, largest first; tiny pieces (below 1 mm² or 5 % of the largest) are left out.
// cap.gap: typical (median) distance between the two parts on this face, 0 for an ordinary cut.
export function seamCaps(a, b) {
  const dist = [], faces = findContact(a, b, null, SEAM_GAP, dist);
  const at = new Map(faces.map((f, i) => [f, dist[i]]));
  let caps = faces.length ? splitFaces(a, faces).map((g) => Object.assign(capFromFaces(a, g), { gap: median(g.map((f) => at.get(f))) })) : [];
  const big = caps.length ? caps[0].area : 0;
  return caps.filter((c) => c.area >= Math.max(1, big * 0.05));
}

// Connected patches of a face (via shared vertices), largest first
export function splitFaces(mesh, faces) {
  const { pos, tri } = mesh;
  // same position = same vertex (meshes may contain duplicate vertices)
  const id = new Map(), vk = (v) => { const k = Math.round(pos[v * 3] * 1e4) + ',' + Math.round(pos[v * 3 + 1] * 1e4) + ',' + Math.round(pos[v * 3 + 2] * 1e4); let i = id.get(k); if (i === undefined) id.set(k, (i = id.size)); return i; };
  const par = new Int32Array(faces.length).map((_, i) => i);
  const find = (x) => { while (par[x] !== x) { par[x] = par[par[x]]; x = par[x]; } return x; };
  const owner = new Map();
  faces.forEach((f, i) => { for (let k = 0; k < 3; k++) { const v = vk(tri[f * 3 + k]); const o = owner.get(v); if (o === undefined) owner.set(v, i); else par[find(i)] = find(o); } });
  const groups = new Map();
  faces.forEach((f, i) => { const r = find(i); let g = groups.get(r); if (!g) groups.set(r, (g = [])); g.push(f); });
  return [...groups.values()].sort((a, b) => b.length - a.length);
}

// Prepare a cut face: area, centre, mean normal (pointing out of A towards B), boundary edges
export function capFromFaces(mesh, faces) {
  const { pos, tri } = mesh;
  const set = new Set(faces);
  let area = 0; const c = [0, 0, 0], n = [0, 0, 0];
  const tris = [];
  for (const f of faces) {
    const t = triData(pos, tri, f); tris.push(t);
    area += t.area; n[0] += t.n[0] / 2; n[1] += t.n[1] / 2; n[2] += t.n[2] / 2;
    for (let k = 0; k < 3; k++) c[k] += t.area * (t.A[k] + t.B[k] + t.C[k]) / 3;
  }
  if (area > 0) for (let k = 0; k < 3; k++) c[k] /= area;
  // Boundary edges: edges used by only one triangle of the face
  const ec = new Map();
  for (const f of faces) for (let k = 0; k < 3; k++) {
    const u = tri[f * 3 + k], v = tri[f * 3 + (k + 1) % 3]; const kk = u < v ? u + '_' + v : v + '_' + u;
    ec.set(kk, (ec.get(kk) || 0) + 1);
  }
  const edges = [];
  for (const [kk, cnt] of ec) if (cnt === 1) { const [u, v] = kk.split('_').map(Number); edges.push([[pos[u * 3], pos[u * 3 + 1], pos[u * 3 + 2]], [pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]]]); }
  return { faces: Array.from(faces), set, tris, area, center: c, normal: nrm(n), edges };
}

// Direction in which B comes off A's cut face (unit vector, pointing out of A towards B). The plain mean normal goes
// wrong as soon as the face is not flat: an insert or a sunken piece sits in a column whose walls are parallel to
// its axis, and where the column runs through a thin part (an ear, a fin) there is little or no floor, so the
// walls - rarely symmetric - pull the mean sideways. Instead the direction is chosen like a mould's pull direction:
// as little of the face as possible may stand in the way (faces looking against the movement), and of the free
// directions the one that opens the face the most. For a flat cut face this is exactly its normal.
export function capPullDir(cap) {
  const m = cap.normal;
  const tris = cap.tris; if (!tris || tris.length < 2) return m.slice();
  // Merge into at most ~1500 weighted normals so long seams stay fast
  const N = [], A = []; let tot = 0;
  const step = Math.max(1, Math.floor(tris.length / 1500));
  for (let i = 0; i < tris.length; i += step) {
    const n = [0, 0, 0]; let a = 0;
    for (let j = i; j < Math.min(i + step, tris.length); j++) { const t = tris[j], l = 2 * t.area; if (l < 1e-12) continue; n[0] += t.n[0] / 2; n[1] += t.n[1] / 2; n[2] += t.n[2] / 2; a += t.area; }
    const l = Math.hypot(...n); if (a < 1e-12 || l < 1e-12) continue;
    // a patch whose normals cancel keeps its area but counts as facing the averaged direction only partly
    N.push(n[0] / l, n[1] / l, n[2] / l); A.push(a); tot += a;
  }
  if (!tot) return m.slice();
  const score = (d) => {
    let open = 0, block = 0;
    for (let k = 0, q = 0; q < A.length; q++, k += 3) { const c = N[k] * d[0] + N[k + 1] * d[1] + N[k + 2] * d[2]; if (c >= 0) open += A[q] * c; else block -= A[q] * c; }
    return (open - 4 * block) / tot + 0.02 * (d[0] * m[0] + d[1] * m[1] + d[2] * m[2]);
  };
  let best = m.slice(), bs = score(best);
  const tryDir = (d) => { const l = Math.hypot(...d); if (l < 1e-9) return; d = d.map((x) => x / l); const s2 = score(d); if (s2 > bs) { bs = s2; best = d; } };
  // Coarse search over the sphere (Fibonacci points), then refine around the best direction
  const K = 400, ga = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < K; i++) { const z = 1 - (2 * i + 1) / K, r = Math.sqrt(1 - z * z), ph = i * ga; tryDir([r * Math.cos(ph), r * Math.sin(ph), z]); }
  for (let ang = 0.08; ang > 0.002; ang *= 0.6) {
    let moved = true;
    for (let guard = 0; moved && guard < 20; guard++) {
      moved = false;
      const ax = Math.abs(best[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
      const u = [best[1] * ax[2] - best[2] * ax[1], best[2] * ax[0] - best[0] * ax[2], best[0] * ax[1] - best[1] * ax[0]], lu = Math.hypot(...u);
      const uu = u.map((x) => x / lu), v = [best[1] * uu[2] - best[2] * uu[1], best[2] * uu[0] - best[0] * uu[2], best[0] * uu[1] - best[1] * uu[0]];
      const b0 = bs;
      for (let j = 0; j < 8; j++) { const t = (j * Math.PI) / 4, c = Math.cos(t) * ang, s3 = Math.sin(t) * ang; tryDir([0, 1, 2].map((k) => best[k] + c * uu[k] + s3 * v[k])); }
      if (bs > b0 + 1e-9) moved = true;
    }
  }
  return best;
}

// Plug axis of a cut face: a stub or insert has side walls that are parallel to its axis, so the axis is the
// direction all wall normals are perpendicular to (smallest eigenvector of the area-weighted normal covariance of
// the wall triangles). Returns null when the face has no such walls (flat or free-form face). The sign follows
// capPullDir, which is also the starting point for picking the wall triangles.
export function capPlugDir(cap, d0 = capPullDir(cap)) {
  const tris = cap.tris; if (!tris || tris.length < 8) return null;
  const C = [0, 0, 0, 0, 0, 0]; // xx yy zz xy xz yz
  let total = 0, wall = 0;
  for (const t of tris) {
    total += t.area;
    if (Math.abs(t.n[0] * d0[0] + t.n[1] * d0[1] + t.n[2] * d0[2]) > 0.5) continue;
    const a = t.area; wall += a;
    C[0] += a * t.n[0] * t.n[0]; C[1] += a * t.n[1] * t.n[1]; C[2] += a * t.n[2] * t.n[2];
    C[3] += a * t.n[0] * t.n[1]; C[4] += a * t.n[0] * t.n[2]; C[5] += a * t.n[1] * t.n[2];
  }
  if (!total || wall < 0.04 * total) return null;
  const mul = (v) => [C[0] * v[0] + C[3] * v[1] + C[4] * v[2], C[3] * v[0] + C[1] * v[1] + C[5] * v[2], C[4] * v[0] + C[5] * v[1] + C[2] * v[2]];
  const lam = C[0] + C[1] + C[2];
  let d = d0.slice();
  for (let it = 0; it < 80; it++) { // power iteration on (lam*I - C): largest = smallest eigenvalue of C
    const c = mul(d), v = [lam * d[0] - c[0], lam * d[1] - c[1], lam * d[2] - c[2]], l = Math.hypot(...v);
    if (l < 1e-12) return null; d = [v[0] / l, v[1] / l, v[2] / l];
  }
  const c = mul(d); if ((c[0] * d[0] + c[1] * d[1] + c[2] * d[2]) / wall > 0.04) return null; // walls are not parallel to one axis
  // A wall set that only spans a plane (two parallel walls, one cylinder side) leaves the axis open: any direction in
  // that plane fits, so the one nearest the mould direction is taken
  const cs = d[0] * d0[0] + d[1] * d0[1] + d[2] * d0[2];
  if (Math.abs(cs) < 0.5) {
    const e = [d0[0] - cs * d[0], d0[1] - cs * d[1], d0[2] - cs * d[2]], le = Math.hypot(...e);
    if (le < 1e-9) return null;
    const u = e.map((x) => x / le), ce = mul(u);
    if ((ce[0] * u[0] + ce[1] * u[1] + ce[2] * u[2]) / wall > 0.04) return null;
    // only part of a wall: not a firm axis, so the result is marked as loose
    const loose = d0.slice(); loose.loose = true; return loose;
  }
  return cs < 0 ? d.map((x) => -x) : d;
}
// Direction the part comes off its cut face: the plug axis when there is one, else the mould-style pull direction
export const capExplodeDir = (cap) => { const d0 = capPullDir(cap); return capPlugDir(cap, d0) || d0; };

// Distance from a point to the boundary of the cut face
export function edgeDist(cap, p) {
  let best = Infinity;
  for (const [A, B] of cap.edges) {
    const ab = sub(B, A), t = Math.max(0, Math.min(1, dot(sub(p, A), ab) / (dot(ab, ab) || 1)));
    const d = len(sub(p, [A[0] + ab[0] * t, A[1] + ab[1] * t, A[2] + ab[2] * t]));
    if (d < best) best = d;
  }
  return best;
}

// Radius of the largest inscribed circle of the cut face (used for automatic connector size) and the most open
// spot (used for the seam number, keeping distance from the boundary and from connectors). Samples up to 400
// triangle centres, then refines around the best point.
export function capFreeSpot(cap, avoid = []) {
  const E = cap.edges, ne = E.length, ex = new Float64Array(ne * 6);
  E.forEach(([A, B], i) => { ex.set(A, i * 6); ex.set(B, i * 6 + 3); });
  const dist = (px, py, pz) => {
    let best = Infinity;
    for (let i = 0; i < ex.length; i += 6) {
      const ax = ex[i], ay = ex[i + 1], az = ex[i + 2], bx = ex[i + 3] - ax, by = ex[i + 4] - ay, bz = ex[i + 5] - az;
      const qx = px - ax, qy = py - ay, qz = pz - az, bb = bx * bx + by * by + bz * bz || 1;
      let t = (qx * bx + qy * by + qz * bz) / bb; t = t < 0 ? 0 : t > 1 ? 1 : t;
      const dx = qx - bx * t, dy = qy - by * t, dz = qz - bz * t, d = dx * dx + dy * dy + dz * dz;
      if (d < best) best = d;
    }
    let d = Math.sqrt(best);
    for (const a of avoid) d = Math.min(d, Math.hypot(px - a.p[0], py - a.p[1], pz - a.p[2]) - a.r);
    return d;
  };
  const T = cap.tris, n = T.length, step = Math.max(1, Math.floor(n / 400));
  const cen = (t) => [(t.A[0] + t.B[0] + t.C[0]) / 3, (t.A[1] + t.B[1] + t.C[1]) / 3, (t.A[2] + t.B[2] + t.C[2]) / 3];
  let best = -Infinity, bp = null;
  for (let i = 0; i < n; i += step) { const c = cen(T[i]); const d = dist(c[0], c[1], c[2]); if (d > best) { best = d; bp = c; } }
  // Refine: all triangles near the best point (the sample may narrowly miss the centre)
  if (bp && step > 1) {
    const c0 = bp, R = Math.max(best, 1) * 0.5;
    let m = 0;
    for (let i = 0; i < n && m < 400; i++) { const c = cen(T[i]); if (Math.hypot(c[0] - c0[0], c[1] - c0[1], c[2] - c0[2]) > R) continue; m++; const d = dist(c[0], c[1], c[2]); if (d > best) { best = d; bp = c; } }
  }
  return { p: bp, d: best };
}
export function capInRadius(cap) {
  if (cap._rin === undefined) cap._rin = Math.max(0, capFreeSpot(cap).d);
  return cap._rin;
}

// Local frame at a point: mean normal within radius r and how far the surface rises (amax) and falls (amin)
// along that axis. This gives the hole depth and the unevenness.
// Uses a grid over the triangles of the cut face, so suggesting connectors does not test every sample point
// against every triangle.
const capGrids = new WeakMap();
function capGrid(cap) {
  let G = capGrids.get(cap); if (G) return G;
  const T = cap.tris, n = T.length;
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (const t of T) for (const v of [t.A, t.B, t.C]) for (let k = 0; k < 3; k++) { if (v[k] < mn[k]) mn[k] = v[k]; if (v[k] > mx[k]) mx[k] = v[k]; }
  const cs = Math.max(0.25, Math.sqrt((cap.area || 1) / Math.max(1, n)) * 4);
  const res = [0, 1, 2].map((k) => Math.max(1, Math.min(512, Math.ceil((mx[k] - mn[k]) / cs) + 1)));
  const cell = new Map();
  const ci = (k, x) => Math.max(0, Math.min(res[k] - 1, Math.floor((x - mn[k]) / cs)));
  for (let i = 0; i < n; i++) {
    const t = T[i];
    const lo = [0, 1, 2].map((k) => ci(k, Math.min(t.A[k], t.B[k], t.C[k]))), hi = [0, 1, 2].map((k) => ci(k, Math.max(t.A[k], t.B[k], t.C[k])));
    for (let x = lo[0]; x <= hi[0]; x++) for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) {
      const key = (z * res[1] + y) * res[0] + x; let a = cell.get(key); if (!a) cell.set(key, (a = [])); a.push(i);
    }
  }
  G = { mn, cs, res, ci, cell, mark: new Uint32Array(n), stamp: 0 };
  capGrids.set(cap, G); return G;
}
// Triangles whose bounding box can touch the sphere around p with radius R
function capNear(cap, p, R) {
  const G = capGrid(cap), out = [];
  if (++G.stamp >= 0xffffffff) { G.mark.fill(0); G.stamp = 1; }
  const lo = [0, 1, 2].map((k) => G.ci(k, p[k] - R)), hi = [0, 1, 2].map((k) => G.ci(k, p[k] + R));
  for (let x = lo[0]; x <= hi[0]; x++) for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) {
    const a = G.cell.get((z * G.res[1] + y) * G.res[0] + x); if (!a) continue;
    for (const i of a) if (G.mark[i] !== G.stamp) { G.mark[i] = G.stamp; out.push(cap.tris[i]); }
  }
  return out;
}
export function localFrame(cap, p, r, axis = null) {
  const n = [0, 0, 0]; let w = 0;
  const r2 = r * r;
  const near = capNear(cap, p, 2 * r);
  for (const t of near) {
    if (pointTri2(p, t.A, t.B, t.C) > r2) continue;
    n[0] += t.n[0]; n[1] += t.n[1]; n[2] += t.n[2]; w += t.area;
  }
  const nn = w ? nrm(n) : cap.normal;
  const ax = axis || nn;
  let amin = 0, amax = 0;
  const probe = (q) => { const d = sub(q, p), a = dot(d, ax); const radial = len([d[0] - ax[0] * a, d[1] - ax[1] * a, d[2] - ax[2] * a]); if (radial <= r) { if (a < amin) amin = a; if (a > amax) amax = a; } };
  for (const t of near) {
    if (pointTri2(p, t.A, t.B, t.C) > r2 * 4) continue;
    probe(t.A); probe(t.B); probe(t.C);
    for (const [u, v] of [[t.A, t.B], [t.B, t.C], [t.C, t.A]]) probe([(u[0] + v[0]) / 2, (u[1] + v[1]) / 2, (u[2] + v[2]) / 2]);
    probe([(t.A[0] + t.B[0] + t.C[0]) / 3, (t.A[1] + t.B[1] + t.C[1]) / 3, (t.A[2] + t.B[2] + t.C[2]) / 3]);
  }
  return { normal: nn, amin, amax };
}

// Evenly distributed sample points on the face (fixed sequence, so results are reproducible)
function samplePoints(cap, n) {
  const out = []; let acc = 0;
  const step = cap.area / n; let next = step / 2;
  let s = 0.5;
  for (const t of cap.tris) {
    acc += t.area;
    while (next <= acc) {
      s = (s * 9301 + 49297) % 233280 / 233280; let u = s; s = (s * 9301 + 49297) % 233280 / 233280; let v = s;
      if (u + v > 1) { u = 1 - u; v = 1 - v; }
      out.push([t.A[0] + (t.B[0] - t.A[0]) * u + (t.C[0] - t.A[0]) * v, t.A[1] + (t.B[1] - t.A[1]) * u + (t.C[1] - t.A[1]) * v, t.A[2] + (t.B[2] - t.A[2]) * u + (t.C[2] - t.A[2]) * v]);
      next += step;
    }
  }
  return out;
}

// Automatic placement: far from the boundary, flat, evenly spaced. co: { mode, count, radius, tol, wall,
// minSpacing }
const sugMemo = new WeakMap();
// Exchange precomputed data for suggestions (worker -> window), so the quick preview in the window does not have
// to compute it
export function getSugMemo(cap) { const m = sugMemo.get(cap); return m ? { pts: m.pts, fr: [...m.fr].map(([k, v]) => [k, v.map((x) => x && { normal: x.normal, amin: x.amin, amax: x.amax })]) } : null; }
export function setSugMemo(cap, d) { if (!d || sugMemo.get(cap)) return; sugMemo.set(cap, { pts: d.pts, fr: new Map(d.fr) }); }
export function suggestPins(cap, co, fits = null, approx = false) {
  const need = co.radius + co.tol + co.wall;
  const limit = co.mode === 'magnet' ? 0.8 : Math.max(0.5, 0.15 * (co.length || 0));
  const cands = [];
  // Cache sample points, boundary distance and local frame per face and radius. Count, length, wall etc. do not
  // affect them, so re-suggesting after a value change only costs the selection step. approx without precomputed
  // data: compute nothing (null); the worker delivers the suggestion.
  if (approx && !sugMemo.get(cap)) return null;
  let memo = sugMemo.get(cap); if (!memo) sugMemo.set(cap, (memo = { pts: samplePoints(cap, 500).map((p) => ({ p, e: edgeDist(cap, p) })), fr: new Map() }));
  const rk = (co.radius + co.tol).toFixed(4);
  let frs = memo.fr.get(rk);
  // approx (quick preview in the window): for a new radius, reuse the frame of the nearest radius already
  // computed; the worker does the exact calculation.
  if (!frs && approx && memo.fr.size) { let bd = Infinity; for (const [k, v] of memo.fr) { const d = Math.abs(Number(k) - Number(rk)); if (d < bd) { bd = d; frs = v; } } frs = frs.slice(); }
  else if (!frs) { frs = new Array(memo.pts.length).fill(null); memo.fr.set(rk, frs); }
  memo.pts.forEach(({ p, e }, i) => {
    if (e < need) return;
    const fr = frs[i] || (frs[i] = localFrame(cap, p, co.radius + co.tol));
    const flat = fr.amax - fr.amin; if (flat > limit) return;
    cands.push({ p, e, flat, normal: fr.normal });
  });
  cands.sort((x, y) => (y.e - 3 * y.flat) - (x.e - 3 * x.flat));
  const chosen = [];
  const minD = Math.max(co.minSpacing || 0, 2 * need);
  // Take the best point first, then repeatedly the one farthest from those already chosen (among points with
  // enough boundary distance)
  const okCache = new Map();
  const ok = (c) => { if (!fits) return true; if (!okCache.has(c)) okCache.set(c, !!fits(c)); return okCache.get(c); };
  // Magnets: spacing counts up to a share of the face size, so on large faces they spread out instead of
  // clustering in the middle; distance from the edge counts only up to a safe margin beyond the minimum. Other
  // connectors keep preferring thick material (pins and screws gain strength from the wall around them).
  const spread = co.mode === 'magnet';
  const dCap = Math.max(4 * need, 0.6 * Math.sqrt((cap.area || 0) / Math.max(1, co.count)));
  const eCap = 2 * need + 2;
  // Small preference for a set centred on the face, so equal choices end up balanced around the middle
  const ctr = [0, 0, 0]; for (const { p } of memo.pts) for (let k = 0; k < 3; k++) ctr[k] += p[k] / memo.pts.length;
  const pick = (others) => {
    const scored = [], so = [0, 0, 0]; for (const q of others) for (let k = 0; k < 3; k++) so[k] += q.p[k];
    for (const c of cands) {
      let dmin = Infinity; for (const q of others) dmin = Math.min(dmin, len(sub(c.p, q.p)));
      if (dmin < minD) continue;
      if (!others.length) { scored.push([c.e - 3 * c.flat, c]); continue; }
      const off = len(sub(so.map((x, k) => (x + c.p[k]) / (others.length + 1)), ctr));
      scored.push([spread ? Math.min(dmin, dCap) * 2 + Math.min(c.e, eCap) * 0.5 - 3 * c.flat - 0.2 * off : Math.min(dmin, 4 * need) * 2 + c.e * 0.5 - 3 * c.flat, c]);
    }
    scored.sort((x, y) => y[0] - x[0]);
    // Expensive wall check only for the best candidates, until one fits
    let tried = 0;
    for (const [, c] of scored) { if (okCache.get(c) === false) continue; if (ok(c)) return c; if (++tried > 25) break; }
    return null;
  };
  while (chosen.length < co.count) { const best = pick(chosen); if (!best) break; chosen.push(best); }
  // The first connector was placed alone (in the middle); place each one again against the others, so the set
  // becomes balanced (e.g. two magnets on both sides of the centre instead of one in the middle)
  if (spread && chosen.length > 1) for (let round = 0; round < 2; round++) for (let i = 0; i < chosen.length; i++) {
    const others = chosen.filter((_, k) => k !== i), c = pick(others);
    if (c) chosen[i] = c;
  }
  // Pins and dowels share one common (averaged) insertion axis. If each stood perpendicular to its own spot,
  // they would point in different directions on wavy faces and the part could not be pushed on.
  const ax = (co.mode === 'peg' || co.mode === 'square' || co.mode === 'dowel') && chosen.length > 1 ? commonAxis(chosen) : null;
  return chosen.map((c) => ({ p: c.p, normal: ax || c.normal, tilt: 0, tiltDir: 0, rot: 0 }));
}
export function commonAxis(list) {
  const s = [0, 0, 0]; for (const c of list) for (let k = 0; k < 3; k++) s[k] += c.normal[k];
  return nrm(s);
}
// Largest angle (degrees) between connector axes
export function axisSpread(pins) {
  let m = 0; const ax = pins.map(pinAxis);
  for (let i = 0; i < ax.length; i++) for (let j = i + 1; j < ax.length; j++) m = Math.max(m, Math.acos(Math.max(-1, Math.min(1, dot(ax[i], ax[j])))) * 180 / Math.PI);
  return m;
}

// Connector axis from face normal and tilt (degrees), tilt direction in the face frame
export function capBasis(n) {
  const ref = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const u = nrm(cross(ref, n)), v = cross(n, u);
  return { u, v, n };
}
export function pinAxis(pin) {
  const { u, v, n } = capBasis(pin.normal);
  const t = (pin.tilt || 0) * Math.PI / 180, d = (pin.tiltDir || 0) * Math.PI / 180;
  const s = Math.sin(t), c = Math.cos(t);
  return nrm([0, 1, 2].map((k) => n[k] * c + (u[k] * Math.cos(d) + v[k] * Math.sin(d)) * s));
}

// Long direction of a cut face (main axis of its area, perpendicular to the normal). Rectangular pins are lined up
// with it, so a long pin lies along a narrow face instead of across it.
export function capMajorDir(cap) {
  if (cap._major) return cap._major;
  const { u, v } = capBasis(cap.normal), c = cap.center;
  let suu = 0, svv = 0, suv = 0;
  for (const t of cap.tris) {
    const m = [(t.A[0] + t.B[0] + t.C[0]) / 3 - c[0], (t.A[1] + t.B[1] + t.C[1]) / 3 - c[1], (t.A[2] + t.B[2] + t.C[2]) / 3 - c[2]];
    const x = dot(m, u), y = dot(m, v);
    suu += t.area * x * x; svv += t.area * y * y; suv += t.area * x * y;
  }
  const a = 0.5 * Math.atan2(2 * suv, suu - svv);
  cap._major = [0, 1, 2].map((k) => u[k] * Math.cos(a) + v[k] * Math.sin(a));
  return cap._major;
}
// Direction of the long side of a rectangular pin with the given axis: the long direction of the face, turned by
// rot degrees around the axis
export function pinDir(cap, axis, rot = 0) {
  const d0 = capMajorDir(cap), a = dot(d0, axis);
  let d = nrm([d0[0] - axis[0] * a, d0[1] - axis[1] * a, d0[2] - axis[2] * a]);
  if (rot) { const r = rot * Math.PI / 180, w = cross(axis, d); d = [0, 1, 2].map((k) => d[k] * Math.cos(r) + w[k] * Math.sin(r)); }
  return d;
}
