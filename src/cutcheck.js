// Check of a finished cut against the drawn lines: how far does the cut edge run from each line, and does it run
// anywhere that no line is? Works on plain arrays (worker and Node scripts). Parts of one cut share the vertices of
// their cut edge; the edge itself ("rim") is where those shared vertices meet vertices that are not shared.
const Q = 1000; // key resolution: 0.001 mm
const REACH = 3; // search grid: how many cells around are searched (cell size follows the warning limit)
const keyOf = (p, i) => `${Math.round(p[i] * Q)},${Math.round(p[i + 1] * Q)},${Math.round(p[i + 2] * Q)}`;

// Points along the lines, about 1 mm apart.
export function sampleLine(l, step = 1, tol = 6) {
  // Dense points: straight between them is as close to the surface as the line itself. Far apart points (the
  // straight stroke would cut through the surface): follow the traced line instead.
  const n0 = l.pts.length;
  let longest = 0;
  for (let i = 0; i < n0; i++) { const a = l.pts[i], b = l.pts[(i + 1) % n0]; longest = Math.max(longest, Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])); }
  const src = l.line && l.line.length > 2 && (longest > 8 * tol || !Array.isArray(l.straight)) ? l.line : l.pts;
  const n = src.length, out = [];
  for (let i = 0; i < n; i++) {
    const a = src[i], b = src[(i + 1) % n], len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]), m = Math.max(1, Math.ceil(len / step));
    for (let k = 0; k < m; k++) { const t = k / m; out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]); }
  }
  return out;
}

// Shared edge vertices of the parts: positions (flat array) of the vertices that lie on the cut edge
export function cutRim(meshes) {
  if (meshes.length < 2) return null;
  const nv = meshes.map((m) => m.pos.length / 3);
  let big = 0; nv.forEach((n, i) => { if (n > nv[big]) big = i; });
  let small = 0; nv.forEach((n, i) => { if (i !== big) small += n; });
  if (small > 2.5e6) return null;
  const keys = new Set();
  for (let i = 0; i < meshes.length; i++) if (i !== big) { const P = meshes[i].pos; for (let v = 0; v < P.length; v += 3) keys.add(keyOf(P, v)); }
  const flags = meshes.map((m, i) => {
    const P = m.pos, f = new Uint8Array(P.length / 3);
    if (i === big) { for (let v = 0; v < P.length; v += 3) if (keys.has(keyOf(P, v))) f[v / 3] = 1; return f; }
    return f; // filled below from the keys that the big part holds
  });
  const common = new Set(); { const P = meshes[big].pos; for (let v = 0; v < P.length; v += 3) if (flags[big][v / 3]) common.add(keyOf(P, v)); }
  for (let i = 0; i < meshes.length; i++) if (i !== big) { const P = meshes[i].pos; for (let v = 0; v < P.length; v += 3) if (common.has(keyOf(P, v))) flags[i][v / 3] = 1; }
  // rim: shared vertex in a triangle that also has an unshared vertex
  const out = [], seen = new Set();
  const m = meshes[big], f = flags[big];
  for (let t = 0; t < m.tri.length; t += 3) {
    const a = m.tri[t], b = m.tri[t + 1], c = m.tri[t + 2], s = f[a] + f[b] + f[c];
    if (s === 0 || s === 3) continue;
    for (const v of [a, b, c]) if (f[v] && !seen.has(v)) { seen.add(v); out.push(m.pos[v * 3], m.pos[v * 3 + 1], m.pos[v * 3 + 2]); }
  }
  return Float64Array.from(out);
}

function gridOf(pts, CELL, stride = 3) {
  const g = new Map();
  for (let i = 0; i < pts.length; i += stride) {
    const k = `${Math.floor(pts[i] / CELL)},${Math.floor(pts[i + 1] / CELL)},${Math.floor(pts[i + 2] / CELL)}`;
    let a = g.get(k); if (!a) g.set(k, a = []); a.push(i);
  }
  return g;
}
// Distance from (x,y,z) to the nearest point of the grid, up to REACH cells of size CELL (larger: returns REACH * CELL)
function nearest(g, pts, x, y, z, CELL) {
  const cx = Math.floor(x / CELL), cy = Math.floor(y / CELL), cz = Math.floor(z / CELL);
  let best = REACH * CELL, bi = -1;
  for (let dx = -REACH; dx <= REACH; dx++) for (let dy = -REACH; dy <= REACH; dy++) for (let dz = -REACH; dz <= REACH; dz++) {
    const a = g.get(`${cx + dx},${cy + dy},${cz + dz}`); if (!a) continue;
    for (const i of a) { const d = Math.hypot(pts[i] - x, pts[i + 1] - y, pts[i + 2] - z); if (d < best) { best = d; bi = i; } }
  }
  return { d: best, i: bi };
}
const r1 = (v) => Math.round(v * 10) / 10;

// meshes: [{pos, tri}] of the parts of one cut; lines: [{pts, line, straight, op}] as sent to the worker.
// Warning limit in mm that fits the size of the model (0.6 % of its diagonal, between 1 and 6 mm).
export function warnLimit(meshes) {
  const lo = [1e30, 1e30, 1e30], hi = [-1e30, -1e30, -1e30];
  for (const m of meshes) for (let i = 0; i < m.pos.length; i += 3) for (let k = 0; k < 3; k++) { const v = m.pos[i + k]; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; }
  const diag = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  return Math.round(Math.max(1, Math.min(6, diag * 0.006)) * 10) / 10;
}
// Result per line: largest and 95 % distance from the line to the cut edge (search limit cap = 2 * tol), where
// the largest is; and for the cut edge as a whole: how many of its vertices are farther than tol/2 from every
// line and the worst of them. A value of cap means "cap or more". tol = warning limit (default: fits the model).
export function measureCut(meshes, lines, tol = warnLimit(meshes)) {
  const rim = cutRim(meshes); if (!rim || rim.length < 9 || !lines.length) return null;
  const CELL = tol * 2 / 3, cap = REACH * CELL, stray = tol / 2;
  const gr = gridOf(rim, CELL);
  const samples = lines.map((l) => sampleLine(l, 1, tol)), flat = [];
  samples.forEach((s) => s.forEach((p) => flat.push(p[0], p[1], p[2])));
  const gs = gridOf(Float64Array.from(flat), CELL), fl = Float64Array.from(flat);
  const per = samples.map((s) => {
    const d = s.map((p) => nearest(gr, rim, p[0], p[1], p[2], CELL).d), o = d.map((_, i) => i).sort((a, b) => d[a] - d[b]);
    const imax = o[o.length - 1];
    return { max: r1(d[imax]), p95: r1(d[o[Math.floor(0.95 * (o.length - 1))]]), at: s[imax].map((v) => Math.round(v)) };
  });
  let worst = 0, wi = -1, far = 0;
  for (let i = 0; i < rim.length; i += 3) { const d = nearest(gs, fl, rim[i], rim[i + 1], rim[i + 2], CELL).d; if (d > stray) far++; if (d > worst) { worst = d; wi = i; } }
  return { tol, cap: r1(cap), stray: r1(stray), lines: per, rim: rim.length / 3, far, strayMax: r1(worst), strayAt: wi >= 0 ? [rim[wi], rim[wi + 1], rim[wi + 2]].map((v) => Math.round(v)) : null };
}
