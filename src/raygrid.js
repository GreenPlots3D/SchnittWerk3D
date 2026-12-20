// Fast ray picking: a grid over the triangles; the ray walks through it cell by cell. Replaces the three.js
// raycast, which tests every triangle on each call (too slow for hover and brush strokes on meshes with millions
// of triangles). With the grid a query takes a fraction of a millisecond.

export function buildRayGrid(pos, tri) {
  const nT = tri.length / 3;
  let mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3) for (let k = 0; k < 3; k++) { const v = pos[i + k]; if (v < mn[k]) mn[k] = v; if (v > mx[k]) mx[k] = v; }
  const size = [0, 1, 2].map((k) => Math.max(mx[k] - mn[k], 1e-6));
  // about 2 triangles per cell, cells as cubic as possible
  const vol = size[0] * size[1] * size[2];
  const cell = Math.cbrt(vol / Math.max(1, nT / 2));
  const res = size.map((s) => Math.max(1, Math.min(256, Math.ceil(s / cell))));
  const cs = size.map((s, k) => s / res[k]);
  const nC = res[0] * res[1] * res[2];
  const ci = (k, v) => Math.min(res[k] - 1, Math.max(0, Math.floor((v - mn[k]) / cs[k])));
  const count = new Uint32Array(nC + 1);
  const box = new Int16Array(nT * 6);
  for (let f = 0; f < nT; f++) {
    const a = tri[f * 3] * 3, b = tri[f * 3 + 1] * 3, c = tri[f * 3 + 2] * 3;
    for (let k = 0; k < 3; k++) {
      const lo = Math.min(pos[a + k], pos[b + k], pos[c + k]), hi = Math.max(pos[a + k], pos[b + k], pos[c + k]);
      box[f * 6 + k] = ci(k, lo); box[f * 6 + 3 + k] = ci(k, hi);
    }
    for (let x = box[f * 6]; x <= box[f * 6 + 3]; x++) for (let y = box[f * 6 + 1]; y <= box[f * 6 + 4]; y++) for (let z = box[f * 6 + 2]; z <= box[f * 6 + 5]; z++) count[(z * res[1] + y) * res[0] + x + 1]++;
  }
  for (let i = 0; i < nC; i++) count[i + 1] += count[i];
  const fill = count.slice(0, nC), items = new Uint32Array(count[nC]);
  for (let f = 0; f < nT; f++) {
    for (let x = box[f * 6]; x <= box[f * 6 + 3]; x++) for (let y = box[f * 6 + 1]; y <= box[f * 6 + 4]; y++) for (let z = box[f * 6 + 2]; z <= box[f * 6 + 5]; z++) items[fill[(z * res[1] + y) * res[0] + x]++] = f;
  }
  return { pos, tri, mn, mx, res, cs, start: count, items, mark: new Uint32Array(nT), stamp: 0 };
}

// Ray o + t*d (part coordinates). Returns { t, face, nx, ny, nz } of the nearest hit, or null.
export function rayGridHit(G, o, d, tMax = Infinity) {
  const { pos, tri, mn, mx, res, cs, start, items, mark } = G;
  // entry into the bounding box
  let t0 = 0, t1 = tMax;
  for (let k = 0; k < 3; k++) {
    if (Math.abs(d[k]) < 1e-12) { if (o[k] < mn[k] || o[k] > mx[k]) return null; continue; }
    let a = (mn[k] - o[k]) / d[k], b = (mx[k] - o[k]) / d[k]; if (a > b) { const s = a; a = b; b = s; }
    if (a > t0) t0 = a; if (b < t1) t1 = b; if (t0 > t1) return null;
  }
  if (++G.stamp >= 0xffffffff) { mark.fill(0); G.stamp = 1; }
  const stamp = G.stamp;
  const p = [0, 1, 2].map((k) => o[k] + d[k] * t0);
  const cell = [0, 1, 2].map((k) => Math.min(res[k] - 1, Math.max(0, Math.floor((p[k] - mn[k]) / cs[k]))));
  const step = [0, 0, 0], tNext = [0, 0, 0], tDelta = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    if (d[k] > 0) { step[k] = 1; tNext[k] = t0 + (mn[k] + (cell[k] + 1) * cs[k] - p[k]) / d[k]; tDelta[k] = cs[k] / d[k]; }
    else if (d[k] < 0) { step[k] = -1; tNext[k] = t0 + (mn[k] + cell[k] * cs[k] - p[k]) / d[k]; tDelta[k] = -cs[k] / d[k]; }
    else { step[k] = 0; tNext[k] = Infinity; tDelta[k] = Infinity; }
  }
  let best = null, bt = tMax;
  for (;;) {
    const id = (cell[2] * res[1] + cell[1]) * res[0] + cell[0];
    for (let i = start[id], e = start[id + 1]; i < e; i++) {
      const f = items[i]; if (mark[f] === stamp) continue; mark[f] = stamp;
      const a = tri[f * 3] * 3, b = tri[f * 3 + 1] * 3, c = tri[f * 3 + 2] * 3;
      const e1x = pos[b] - pos[a], e1y = pos[b + 1] - pos[a + 1], e1z = pos[b + 2] - pos[a + 2];
      const e2x = pos[c] - pos[a], e2y = pos[c + 1] - pos[a + 1], e2z = pos[c + 2] - pos[a + 2];
      const px = d[1] * e2z - d[2] * e2y, py = d[2] * e2x - d[0] * e2z, pz = d[0] * e2y - d[1] * e2x;
      const det = e1x * px + e1y * py + e1z * pz; if (Math.abs(det) < 1e-14) continue;
      const inv = 1 / det, sx = o[0] - pos[a], sy = o[1] - pos[a + 1], sz = o[2] - pos[a + 2];
      const u = (sx * px + sy * py + sz * pz) * inv; if (u < 0 || u > 1) continue;
      const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
      const v = (d[0] * qx + d[1] * qy + d[2] * qz) * inv; if (v < 0 || u + v > 1) continue;
      const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
      if (t > 1e-9 && t < bt) { bt = t; best = { t, face: f, nx: e1y * e2z - e1z * e2y, ny: e1z * e2x - e1x * e2z, nz: e1x * e2y - e1y * e2x }; }
    }
    // next cell; done when the best hit lies before the end of this cell
    let k = tNext[0] < tNext[1] ? (tNext[0] < tNext[2] ? 0 : 2) : (tNext[1] < tNext[2] ? 1 : 2);
    if (bt <= tNext[k] || tNext[k] > t1) break;
    cell[k] += step[k]; if (cell[k] < 0 || cell[k] >= res[k]) break;
    tNext[k] += tDelta[k];
  }
  if (best) { const l = Math.hypot(best.nx, best.ny, best.nz) || 1; best.nx /= l; best.ny /= l; best.nz /= l; }
  return best;
}
