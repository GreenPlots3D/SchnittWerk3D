// ===== Lay parts on the print bed =====
// Scores the poses in which a part can rest on the bed and returns the best ones. Candidates are the faces of
// the convex hull (stable rest positions) plus the known cut faces of the part. A pose is rated by
//   - flat contact: area lying on the bed (adhesion, no supports below it); a cut face counts extra, because
//     it is flat and will not be visible once the parts are assembled,
//   - overhangs: area facing down more steeply than 45° above the bed, i.e. roughly the area that needs
//     supports; on cut faces it counts half, support marks there stay hidden,
//   - the part must fit the build volume (turning about the vertical axis is allowed),
//   - lower and more stable poses win ties.
// Pure geometry on plain arrays; runs in the worker.
import { hullXY, plateYaw } from './chop.js';

let W = null;
export function initBedPose(wasm) { W = wasm; }

const COS_FLAT = Math.cos((15 * Math.PI) / 180);
const COS_OVER = Math.cos((45 * Math.PI) / 180);

// Rotation that turns unit vector d onto (0, 0, -1), as a row-major 3x3 matrix
function rotDown(d) {
  const t = [0, 0, -1], c = d[0] * t[0] + d[1] * t[1] + d[2] * t[2];
  if (c > 1 - 1e-12) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  if (c < -1 + 1e-12) return [1, 0, 0, 0, -1, 0, 0, 0, -1];
  const v = [d[1] * t[2] - d[2] * t[1], d[2] * t[0] - d[0] * t[2], d[0] * t[1] - d[1] * t[0]], k = 1 / (1 + c);
  return [
    v[0] * v[0] * k + c, v[0] * v[1] * k - v[2], v[0] * v[2] * k + v[1],
    v[1] * v[0] * k + v[2], v[1] * v[1] * k + c, v[1] * v[2] * k - v[0],
    v[2] * v[0] * k - v[1], v[2] * v[1] * k + v[0], v[2] * v[2] * k + c,
  ];
}

// pos, tri: mesh of the part. opt.bed: usable build volume [x, y, z] (margin already subtracted), opt.cuts: known
// cut faces [{ n: outward unit normal, area }], opt.max: number of poses returned.
// Returns { poses: [{ d, score, flat, cut, over, h, fits, stable, yaw }] best first, current: the pose as the part lies
// now }; d is the direction that points down.
export function bedPoses(pos, tri, opt = {}) {
  const nT = tri.length / 3, nV = pos.length / 3;
  const bed = opt.bed || [Infinity, Infinity, Infinity], cuts = (opt.cuts || []).filter((c) => c && c.n && c.area > 0);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (let i = 0; i < pos.length; i += 3) { const x = pos[i], y = pos[i + 1], z = pos[i + 2]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z; }
  const diag = Math.hypot(x1 - x0, y1 - y0, z1 - z0) || 1;
  const eps = Math.max(0.05, Math.min(0.3, diag * 0.001)), lift = Math.max(0.6, 3 * eps);

  // Triangle data: area, unit normal, centroid
  const ta = new Float32Array(nT), tn = new Float32Array(nT * 3), tc = new Float32Array(nT * 3);
  let total = 0;
  for (let t = 0; t < nT; t++) {
    const a = tri[3 * t] * 3, b = tri[3 * t + 1] * 3, e = tri[3 * t + 2] * 3;
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2], vx = pos[e] - pos[a], vy = pos[e + 1] - pos[a + 1], vz = pos[e + 2] - pos[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, L = Math.hypot(nx, ny, nz);
    if (L < 1e-12) continue;
    ta[t] = L / 2; total += L / 2;
    tn[3 * t] = nx / L; tn[3 * t + 1] = ny / L; tn[3 * t + 2] = nz / L;
    tc[3 * t] = (pos[a] + pos[b] + pos[e]) / 3; tc[3 * t + 1] = (pos[a + 1] + pos[b + 1] + pos[e + 1]) / 3; tc[3 * t + 2] = (pos[a + 2] + pos[b + 2] + pos[e + 2]) / 3;
  }
  // Smallest contact area that still makes a stable stand (organic parts often touch the bed only at points)
  const flatMin = Math.max(50, total * 0.004);
  // Triangles on a known cut face (normal within 3° of a cut normal); position is not checked, so parallel faces
  // elsewhere also count, which is rare on organic models
  const onCut = new Uint8Array(nT);
  if (cuts.length) {
    const cosCut = Math.cos((3 * Math.PI) / 180);
    for (let t = 0; t < nT; t++) for (const c of cuts) if (tn[3 * t] * c.n[0] + tn[3 * t + 1] * c.n[1] + tn[3 * t + 2] * c.n[2] > cosCut) { onCut[t] = 1; break; }
  }

  // Candidate directions: hull faces (where the part comes to rest) and the cut faces
  const cand = [];
  const addDir = (d, support) => {
    const L = Math.hypot(d[0], d[1], d[2]); if (L < 1e-12) return;
    const u = [d[0] / L, d[1] / L, d[2] / L];
    const same = cand.find((q) => q.d[0] * u[0] + q.d[1] * u[1] + q.d[2] * u[2] > Math.cos((3 * Math.PI) / 180));
    if (same) { same.support = Math.max(same.support, support); return; }
    cand.push({ d: u, support });
  };
  if (W && nV >= 4) {
    const pts = new Array(nV); for (let j = 0; j < nV; j++) pts[j] = [pos[3 * j], pos[3 * j + 1], pos[3 * j + 2]];
    const H = W.Manifold.hull(pts), hm = H.getMesh(); H.delete();
    const hp = hm.vertProperties, np = hm.numProp, ht = hm.triVerts, facets = [];
    for (let t = 0; t < ht.length; t += 3) {
      const a = ht[t] * np, b = ht[t + 1] * np, c = ht[t + 2] * np;
      const ux = hp[b] - hp[a], uy = hp[b + 1] - hp[a + 1], uz = hp[b + 2] - hp[a + 2], vx = hp[c] - hp[a], vy = hp[c + 1] - hp[a + 1], vz = hp[c + 2] - hp[a + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, L = Math.hypot(nx, ny, nz);
      if (L < 1e-12) continue;
      const d = [nx / L, ny / L, nz / L], off = d[0] * hp[a] + d[1] * hp[a + 1] + d[2] * hp[a + 2];
      const f = facets.find((q) => q.d[0] * d[0] + q.d[1] * d[1] + q.d[2] * d[2] > 0.99985 && Math.abs(q.off - off) < eps);
      if (f) { f.support += L / 2; f.n[0] += nx; f.n[1] += ny; f.n[2] += nz; } else facets.push({ d, off, support: L / 2, n: [nx, ny, nz] });
    }
    facets.sort((a, b) => b.support - a.support);
    for (const f of facets.slice(0, 32)) addDir(f.n, f.support);
  }
  for (const c of cuts) addDir(c.n, c.area);
  // The pose as the part lies now: a hull face within 3° of straight down (the real resting face of a slightly
  // uneven base), otherwise straight down itself
  addDir([0, 0, -1], 0);
  const cur = cand.find((q) => q.d[2] < -Math.cos((3 * Math.PI) / 180));
  cur.current = true;
  for (const d of [[0, 0, 1], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0]]) addDir(d, 0);

  // Vertex subset for the footprint (the hull in the plane only needs the outline, every vertex is not required)
  const stride = Math.max(1, Math.floor(nV / 150000));
  const sub = new Float32Array(Math.ceil(nV / stride) * 3);
  for (let j = 0, k = 0; j < nV; j += stride, k += 3) { sub[k] = pos[3 * j]; sub[k + 1] = pos[3 * j + 1]; sub[k + 2] = pos[3 * j + 2]; }
  const rp = new Float32Array(sub.length);

  for (const c of cand) {
    const d = c.d;
    let hmax = -Infinity, hmin = Infinity;
    for (let i = 0; i < pos.length; i += 3) { const h = pos[i] * d[0] + pos[i + 1] * d[1] + pos[i + 2] * d[2]; if (h > hmax) hmax = h; if (h < hmin) hmin = h; }
    let flat = 0, cut = 0, over = 0;
    for (let t = 0; t < nT; t++) {
      const a = ta[t]; if (!a) continue;
      const nd = tn[3 * t] * d[0] + tn[3 * t + 1] * d[1] + tn[3 * t + 2] * d[2];
      if (nd < COS_OVER) continue;
      const ht = hmax - (tc[3 * t] * d[0] + tc[3 * t + 1] * d[1] + tc[3 * t + 2] * d[2]);
      if (ht <= eps) { if (nd >= COS_FLAT) { flat += a; if (onCut[t]) cut += a; } }
      else if (ht > lift) over += onCut[t] ? a * 0.5 : a;
    }
    const R = rotDown(d);
    for (let i = 0; i < sub.length; i += 3) { const x = sub[i], y = sub[i + 1], z = sub[i + 2]; rp[i] = R[0] * x + R[1] * y + R[2] * z; rp[i + 1] = R[3] * x + R[4] * y + R[5] * z; rp[i + 2] = 0; }
    const fit = plateYaw(hullXY(rp), [bed[0], bed[1]]);
    const h = hmax - hmin;
    c.flat = flat; c.cut = cut; c.over = over; c.h = h; c.yaw = fit.yaw;
    c.fits = fit.fits && h <= bed[2] + 1e-6;
    // Units are mm²; the height term only decides between otherwise similar poses
    c.stable = flat >= flatMin;
    c.score = 2 * flat + 1.5 * cut - over + 0.3 * Math.min(c.support, flat * 4) - 0.02 * h * diag - 3 * Math.max(0, flatMin - flat) - (c.fits ? 0 : 1e12);
  }
  const pack = (c) => ({ current: !!c.current, d: c.d, score: c.score, flat: c.flat, cut: c.cut, over: c.over, h: c.h, fits: c.fits, stable: c.stable, yaw: c.yaw, area: c.flat });
  cand.sort((a, b) => b.score - a.score);
  const out = [];
  for (const c of cand) {
    if (out.some((o) => o.d[0] * c.d[0] + o.d[1] * c.d[1] + o.d[2] * c.d[2] > Math.cos((10 * Math.PI) / 180))) continue;
    out.push(pack(c));
    if (out.length >= (opt.max || 5)) break;
  }
  return { poses: out, current: cur ? pack(cur) : null, total };
}
