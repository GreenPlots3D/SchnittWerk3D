// Normals with sharp edges for indexed meshes (also with millions of triangles): only vertices on real edges
// (e.g. hole rims, cut edges) are split, everything else stays smooth.
//
// Flat faces (cut caps, flat bottoms) get special treatment: their triangulation is often a fan of long,
// needle-thin triangles. Smoothing across the rim would bend the normals at the rim vertices, and the
// interpolation along the needles then shows as streaks on a face that is geometrically flat. Such faces are
// found as large planes and always shaded with the exact plane normal, separated from the neighbouring wall.

const MAX_PLANES = 32;

// Large planar regions: candidate planes from binned face planes (area-weighted), then every vertex is tested
// against every plane by distance, so needle triangles with imprecise face normals are found as well.
// Returns per-face plane index + 1 (0 = none) and the plane normals, or null.
function findPlanes(pos, tri, fn, fa) {
  const nT = tri.length / 3, nV = pos.length / 3;
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i], y = pos[i + 1], z = pos[i + 2];
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z;
  }
  const mn = [x0, y0, z0], mx = [x1, y1, z1];
  const diag = Math.hypot(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]);
  if (!(diag > 0)) return null;
  const big = Math.max(Math.abs(mn[0]), Math.abs(mn[1]), Math.abs(mn[2]), Math.abs(mx[0]), Math.abs(mx[1]), Math.abs(mx[2]));
  const tol = 1e-5 * diag + 4e-7 * big; // float32 rounding of points on a plane stays far below this
  const NB = 60, dBin = 20 * tol; // normal bins ~1.5 degrees, offset bins well above the rounding noise
  // Seeds from a sample of the faces (large planes are hit anyway); keeps this cheap on millions of triangles
  const step = Math.max(1, Math.floor(nT / 150000));
  let total = 0;
  const idx = new Map(), A = [], NX = [], NY = [], NZ = [], D = [];
  for (let f = 0; f < nT; f += step) {
    const a = fa[f]; if (!(a > 0)) continue;
    total += a;
    const nx = fn[f * 3], ny = fn[f * 3 + 1], nz = fn[f * 3 + 2], v = tri[f * 3] * 3;
    const d = nx * pos[v] + ny * pos[v + 1] + nz * pos[v + 2];
    const key = ((Math.round(nx * NB) + NB) * 128 + (Math.round(ny * NB) + NB)) * 128 + (Math.round(nz * NB) + NB) + 2097152 * (Math.round(d / dBin) + 4194304);
    let e = idx.get(key);
    if (e === undefined) { e = A.length; idx.set(key, e); A.push(0); NX.push(0); NY.push(0); NZ.push(0); D.push(0); }
    A[e] += a; NX[e] += nx * a; NY[e] += ny * a; NZ[e] += nz * a; D[e] += d * a;
  }
  const minArea = Math.max(2e-4 * total, (1e-3 * diag) ** 2 / step);
  const cand = [];
  for (let e = 0; e < A.length; e++) if (A[e] >= minArea) cand.push({ a: A[e], n: [NX[e], NY[e], NZ[e]], d: D[e] });
  cand.sort((p, q) => q.a - p.a);
  if (!cand.length) return null;
  const planes = [];
  for (const e of cand) {
    const l = Math.hypot(...e.n); if (!l) continue;
    const n = [e.n[0] / l, e.n[1] / l, e.n[2] / l], d = e.d / e.a;
    if (planes.some((p) => p.n[0] * n[0] + p.n[1] * n[1] + p.n[2] * n[2] > 0.9995 && Math.abs(p.d - d) < 4 * dBin)) continue;
    planes.push({ n, d });
    if (planes.length >= MAX_PLANES) break;
  }
  // Points on each plane (bit mask per vertex)
  const mask = new Uint32Array(nV);
  for (let p = 0; p < planes.length; p++) {
    const [px, py, pz] = planes[p].n, pd = planes[p].d, bit = 1 << p;
    for (let v = 0, i = 0; v < nV; v++, i += 3) if (Math.abs(px * pos[i] + py * pos[i + 1] + pz * pos[i + 2] - pd) < tol) mask[v] |= bit;
  }
  // Faces with all corners on a plane and the same orientation; the plane normal is refined from their summed
  // cross products (exact for a flat region even if single needles are imprecise)
  const fp = new Uint8Array(nT), sum = planes.map(() => [0, 0, 0]);
  let any = false;
  for (let f = 0; f < nT; f++) {
    let m = mask[tri[f * 3]] & mask[tri[f * 3 + 1]] & mask[tri[f * 3 + 2]];
    while (m) {
      const p = 31 - Math.clz32(m & -m); m &= m - 1;
      const n = planes[p].n;
      if (fn[f * 3] * n[0] + fn[f * 3 + 1] * n[1] + fn[f * 3 + 2] * n[2] < 0) continue;
      fp[f] = p + 1; any = true;
      sum[p][0] += fn[f * 3] * fa[f]; sum[p][1] += fn[f * 3 + 1] * fa[f]; sum[p][2] += fn[f * 3 + 2] * fa[f];
      break;
    }
  }
  if (!any) return null;
  const pn = new Float32Array(planes.length * 3);
  planes.forEach((p, i) => { const s = sum[i], l = Math.hypot(...s); const n = l ? [s[0] / l, s[1] / l, s[2] / l] : p.n; pn[i * 3] = n[0]; pn[i * 3 + 1] = n[1]; pn[i * 3 + 2] = n[2]; });
  return { fp, pn };
}

export function creasedNormals(pos, tri, angleDeg = 40) {
  const nT = tri.length / 3, nV = pos.length / 3;
  const fn = new Float32Array(nT * 3), vn = new Float32Array(nV * 3), fa = new Float32Array(nT);
  for (let f = 0; f < nT; f++) {
    const a = tri[f * 3] * 3, b = tri[f * 3 + 1] * 3, c = tri[f * 3 + 2] * 3;
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; // length = 2 * area
    vn[a] += nx; vn[a + 1] += ny; vn[a + 2] += nz;
    vn[b] += nx; vn[b + 1] += ny; vn[b + 2] += nz;
    vn[c] += nx; vn[c + 1] += ny; vn[c + 2] += nz;
    const l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1; fa[f] = l / 2; fn[f * 3] = nx / l; fn[f * 3 + 1] = ny / l; fn[f * 3 + 2] = nz / l;
  }
  for (let v = 0; v < nV; v++) { const x = vn[v * 3], y = vn[v * 3 + 1], z = vn[v * 3 + 2], l = Math.sqrt(x * x + y * y + z * z) || 1; vn[v * 3] /= l; vn[v * 3 + 1] /= l; vn[v * 3 + 2] /= l; }
  const cosA = Math.cos((angleDeg * Math.PI) / 180), cosH = Math.cos((angleDeg * Math.PI) / 360);
  const pl = findPlanes(pos, tri, fn, fa), fp = pl ? pl.fp : null, pn = pl ? pl.pn : null;
  // find sharp vertices; a vertex of a flat face is sharp unless all its faces lie in that plane
  const sharp = new Uint8Array(nV); let nS = 0;
  const vp = fp ? new Int16Array(nV).fill(-1) : null; // plane of the faces around a vertex, -2 = mixed
  if (fp) for (let f = 0; f < nT; f++) for (let k = 0; k < 3; k++) { const v = tri[f * 3 + k], p = fp[f]; if (vp[v] === -1) vp[v] = p; else if (vp[v] !== p) vp[v] = -2; }
  for (let f = 0; f < nT; f++) for (let k = 0; k < 3; k++) {
    const v = tri[f * 3 + k];
    if (sharp[v]) continue;
    if (vp && vp[v] !== -1 && vp[v] !== 0) {
      if (vp[v] === -2) { sharp[v] = 1; nS++; }
      else { const i = (vp[v] - 1) * 3; vn[v * 3] = pn[i]; vn[v * 3 + 1] = pn[i + 1]; vn[v * 3 + 2] = pn[i + 2]; }
      continue;
    }
    if (fn[f * 3] * vn[v * 3] + fn[f * 3 + 1] * vn[v * 3 + 1] + fn[f * 3 + 2] * vn[v * 3 + 2] < cosH) { sharp[v] = 1; nS++; }
  }
  if (!nS) return { pos, tri, normal: vn };
  // collect triangles per sharp vertex
  const cnt = new Uint32Array(nV + 1);
  for (let i = 0; i < tri.length; i++) if (sharp[tri[i]]) cnt[tri[i] + 1]++;
  for (let v = 0; v < nV; v++) cnt[v + 1] += cnt[v];
  const list = new Uint32Array(cnt[nV]), fill = cnt.slice(0, nV);
  for (let i = 0; i < tri.length; i++) if (sharp[tri[i]]) list[fill[tri[i]]++] = i; // corner index (triangle*3+k)
  const outTri = Uint32Array.from(tri);
  const extraPos = [], extraN = [];
  let next = nV;
  for (let v = 0; v < nV; v++) {
    if (!sharp[v]) continue;
    const seeds = []; // per group: [nx,ny,nz sum, leading normal, corners]
    for (let j = cnt[v]; j < cnt[v + 1]; j++) {
      const corner = list[j], f = (corner / 3) | 0, p = fp ? fp[f] : 0;
      if (p) { // flat face: one group per plane with the exact plane normal
        let g = seeds.find((s) => s.p === p);
        if (!g) { const i = (p - 1) * 3; g = { p, l: null, s: [pn[i], pn[i + 1], pn[i + 2]], c: [] }; seeds.push(g); }
        g.c.push(corner); continue;
      }
      const nx = fn[f * 3], ny = fn[f * 3 + 1], nz = fn[f * 3 + 2];
      let g = null;
      for (const s of seeds) if (!s.p && nx * s.l[0] + ny * s.l[1] + nz * s.l[2] > cosA) { g = s; break; }
      if (!g) { g = { p: 0, l: [nx, ny, nz], s: [0, 0, 0], c: [] }; seeds.push(g); }
      g.s[0] += nx; g.s[1] += ny; g.s[2] += nz; g.c.push(corner);
    }
    seeds.forEach((g, i) => {
      const l = Math.hypot(...g.s) || 1, n = [g.s[0] / l, g.s[1] / l, g.s[2] / l];
      if (i === 0) { vn[v * 3] = n[0]; vn[v * 3 + 1] = n[1]; vn[v * 3 + 2] = n[2]; return; }
      extraPos.push(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]); extraN.push(...n);
      for (const c of g.c) outTri[c] = next;
      next++;
    });
  }
  const P = new Float32Array(pos.length + extraPos.length); P.set(pos); P.set(extraPos, pos.length);
  const N = new Float32Array(P.length); N.set(vn); N.set(extraN, vn.length);
  return { pos: P, tri: outTri, normal: N };
}
