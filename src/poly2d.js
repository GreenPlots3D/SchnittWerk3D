// Planar polygons: ear clipping (also keeps collinear vertices) and self-intersection test
export function earClip(poly) {
  const n = poly.length;
  let area = 0; for (let i = 0; i < n; i++) { const a = poly[i], b = poly[(i + 1) % n]; area += a[0] * b[1] - b[0] * a[1]; }
  const sgn = area >= 0 ? 1 : -1;
  const idx = [...Array(n).keys()];
  const cr = (a, b, c) => ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) * sgn;
  const inTri = (p, a, b, c) => cr(a, b, p) > 1e-12 && cr(b, c, p) > 1e-12 && cr(c, a, p) > 1e-12;
  const quality = (a, b, c) => { // smallest angle as quality measure
    const ang = (p, q, r) => { const u = [q[0] - p[0], q[1] - p[1]], v = [r[0] - p[0], r[1] - p[1]]; const lu = Math.hypot(...u), lv = Math.hypot(...v); if (!lu || !lv) return 0; return Math.acos(Math.max(-1, Math.min(1, (u[0] * v[0] + u[1] * v[1]) / (lu * lv)))); };
    return Math.min(ang(a, b, c), ang(b, c, a), ang(c, a, b));
  };
  const out = [];
  let guard = 0;
  while (idx.length > 3 && guard++ < n * 4) {
    let bestK = -1, bestQ = -1;
    const m = idx.length;
    const step = m > 400 ? Math.ceil(m / 400) : 1; // do not score every vertex on very long lines
    for (let k0 = 0; k0 < m; k0 += step) {
      for (let k = k0; k < Math.min(m, k0 + 1); k++) {
        const ia = idx[(k + m - 1) % m], ib = idx[k], ic = idx[(k + 1) % m];
        const a = poly[ia], b = poly[ib], c = poly[ic];
        if (cr(a, b, c) < -1e-12) continue; // reflex vertex
        let ok = true;
        for (let t = 0; t < m && ok; t++) { const it = idx[t]; if (it === ia || it === ib || it === ic) continue; if (inTri(poly[it], a, b, c)) ok = false; }
        if (!ok) continue;
        const q = cr(a, b, c) <= 1e-12 ? 1e-6 : quality(a, b, c);
        if (q > bestQ) { bestQ = q; bestK = k; }
      }
    }
    if (bestK < 0) {
      // nothing found (numerical issue): take any non-reflex vertex
      for (let k = 0; k < m; k++) { const a = poly[idx[(k + m - 1) % m]], b = poly[idx[k]], c = poly[idx[(k + 1) % m]]; if (cr(a, b, c) >= -1e-9) { bestK = k; break; } }
      if (bestK < 0) return null;
    }
    const ia = idx[(bestK + m - 1) % m], ib = idx[bestK], ic = idx[(bestK + 1) % m];
    out.push([ia, ib, ic]);
    idx.splice(bestK, 1);
  }
  if (idx.length === 3) out.push([idx[0], idx[1], idx[2]]);
  return out.length === n - 2 ? out : null;
}

// Tests for self-intersection. Uses a grid, so lines with many thousands of vertices stay fast.
export function isSimple(poly) {
  const n = poly.length;
  if (n < 4) return true;
  const d = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const inter = (p1, p2, p3, p4) => {
    const d1 = d(p3, p4, p1), d2 = d(p3, p4, p2), d3 = d(p1, p2, p3), d4 = d(p1, p2, p4);
    return d1 * d2 < 0 && d3 * d4 < 0;
  };
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of poly) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
  const g = Math.max(1, Math.min(512, Math.round(Math.sqrt(n))));
  const sx = (x1 - x0) / g || 1, sy = (y1 - y0) / g || 1;
  const cells = new Map();
  const cl = (v, o, s) => Math.max(0, Math.min(g - 1, Math.floor((v - o) / s)));
  for (let i = 0; i < n; i++) {
    const a = poly[i], b = poly[(i + 1) % n];
    const cx0 = cl(Math.min(a[0], b[0]), x0, sx), cx1 = cl(Math.max(a[0], b[0]), x0, sx);
    const cy0 = cl(Math.min(a[1], b[1]), y0, sy), cy1 = cl(Math.max(a[1], b[1]), y0, sy);
    for (let cx = cx0; cx <= cx1; cx++) for (let cy = cy0; cy <= cy1; cy++) {
      const k = cx * g + cy; let L = cells.get(k); if (!L) cells.set(k, (L = []));
      for (const j of L) {
        if (Math.abs(i - j) < 2 || (i === n - 1 && j === 0) || (j === n - 1 && i === 0)) continue;
        if (inter(a, b, poly[j], poly[(j + 1) % n])) return false;
      }
      L.push(i);
    }
  }
  return true;
}
