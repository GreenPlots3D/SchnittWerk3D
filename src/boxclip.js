// Local booleans on large meshes. A boolean on a mesh with millions of triangles takes seconds even when the
// tool is tiny, because the geometry kernel rebuilds every triangle. Here a closed mesh is cut with an
// axis-aligned box into the closed part inside the box (with flat cap faces on the box sides) and the open rest.
// Booleans then run on the small inner part only; afterwards the cap faces are removed again and the result is
// stitched back onto the unchanged rest along exactly the same vertices. Every step is checked; if anything does
// not fit, the caller falls back to the boolean on the whole mesh.

let W = null;
export function initBoxClip(wasm) { W = wasm; }

export class LocalMiss extends Error {}
const miss = (why) => { throw new LocalMiss(why); };
const f32 = Math.fround;

// Plane k of the box: axis, value, s = +1 (inside is above the value) or -1 (inside is below)
function boxPlanes(box) {
  const P = [];
  for (let a = 0; a < 3; a++) { P.push({ axis: a, val: f32(box.min[a]), s: 1 }); P.push({ axis: a, val: f32(box.max[a]), s: -1 }); }
  return P;
}
// Move the box sides slightly until no vertex lies within eps of them: then no vertex sits on a box side and
// every crossing is a clean one
function clearPlanes(pos, box, eps) {
  const out = { min: box.min.slice(), max: box.max.slice() };
  for (let a = 0; a < 3; a++) for (const side of ['min', 'max']) {
    let v = box[side][a];
    for (let tryNo = 0; tryNo < 40; tryNo++) {
      const fv = f32(v);
      let hit = false;
      for (let i = a; i < pos.length; i += 3) if (Math.abs(pos[i] - fv) < eps) { hit = true; break; }
      if (!hit) { v = fv; break; }
      v += (side === 'min' ? -1 : 1) * eps * (1.7 + tryNo * 0.37);
      if (tryNo === 39) miss('planes');
    }
    out[side][a] = f32(v);
  }
  return out;
}

// Signed volume of a closed mesh (positions, triangles)
export function meshVolume(pos, tri) {
  let v = 0;
  for (let i = 0; i < tri.length; i += 3) {
    const a = tri[i] * 3, b = tri[i + 1] * 3, c = tri[i + 2] * 3;
    v += pos[a] * (pos[b + 1] * pos[c + 2] - pos[b + 2] * pos[c + 1]) - pos[a + 1] * (pos[b] * pos[c + 2] - pos[b + 2] * pos[c]) + pos[a + 2] * (pos[b] * pos[c + 1] - pos[b + 1] * pos[c]);
  }
  return v / 6;
}

// Ray parity test: is point p inside the closed mesh? The ray runs along +x. Callers pass points whose y and z
// equal box plane values, which keep a clearance to every vertex, so the ray never passes through a vertex.
function pointInside(pos, tri, p) {
  const py = p[1], pz = p[2];
  let n = 0;
  for (let i = 0; i < tri.length; i += 3) {
    const a = tri[i] * 3, b = tri[i + 1] * 3, c = tri[i + 2] * 3;
    const ya = pos[a + 1], yb = pos[b + 1], yc = pos[c + 1];
    if ((ya < py && yb < py && yc < py) || (ya > py && yb > py && yc > py)) continue;
    const za = pos[a + 2], zb = pos[b + 2], zc = pos[c + 2];
    if ((za < pz && zb < pz && zc < pz) || (za > pz && zb > pz && zc > pz)) continue;
    // point inside the triangle's projection onto the y-z plane (same sign of all three edge tests)
    const d1 = (yb - ya) * (pz - za) - (zb - za) * (py - ya);
    const d2 = (yc - yb) * (pz - zb) - (zc - zb) * (py - yb);
    const d3 = (ya - yc) * (pz - zc) - (za - zc) * (py - yc);
    if (!((d1 > 0 && d2 > 0 && d3 > 0) || (d1 < 0 && d2 < 0 && d3 < 0))) continue;
    // x of the triangle plane at (py, pz)
    const ux = pos[b] - pos[a], uy = yb - ya, uz = zb - za, vx = pos[c] - pos[a], vy = yc - ya, vz = zc - za;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    if (nx === 0) continue;
    const x = pos[a] - (ny * (py - ya) + nz * (pz - za)) / nx;
    if (x > p[0]) n++;
  }
  return (n & 1) === 1;
}

// Cut the closed mesh (pos, tri) with the box. ref = the closed mesh for inside tests (the same mesh, or the
// original closed mesh when tri is already the open rest of an earlier box). Returns
//   pos:   all vertices (input vertices first, then the new ones) as a Float32Array
//   outer: triangles outside the box (open along the box sides), indices into pos
//   near:  { pos, tri, map } the closed part inside the box with cap faces, map = its vertex -> index into pos
//   planes, seam: box sides and the directed edges of the outer rest along the cut (for the check when stitching)
export function clipToBox(pos, tri, box0, ref, eps = 1e-5) {
  const box = clearPlanes(pos, box0, eps);
  const planes = boxPlanes(box);
  const n0 = pos.length / 3;
  const NP = []; // coordinates of new vertices
  const X = (v, k) => (v < n0 ? pos[v * 3 + k] : NP[(v - n0) * 3 + k]);
  const addV = (x, y, z) => { NP.push(f32(x), f32(y), f32(z)); return n0 + NP.length / 3 - 1; };
  // Inside mask per input vertex (bit k: inside plane k)
  const mask = new Uint8Array(n0);
  for (let v = 0; v < n0; v++) {
    let m = 0;
    for (let k = 0; k < 6; k++) { const p = planes[k]; if (p.s * (pos[v * 3 + p.axis] - p.val) > 0) m |= 1 << k; }
    mask[v] = m;
  }
  const nT = tri.length / 3;
  const outerT = new Uint32Array(tri.length); let nOut = 0;
  // source triangle of every triangle of the rest and of the inner piece (for carrying per-triangle colours)
  const outerTSrc = new Uint32Array(nT), outerSrc = [], nearSrc = [];
  const outer = [], near = [], seam = [], bnd = []; // outer: pieces of clipped triangles; bnd: boundary edges of the inner surface on the box sides
  const eKey = new Map(); // shared vertices on input edges: "lo,hi,k"
  const fKey = new Map(); // vertices where a box edge pierces a triangle: "t,j,k"
  const onP = new Map(); // vertex -> bits of the box planes it lies on (new vertices only)
  for (let t = 0; t < nT; t++) {
    const a = tri[t * 3], b = tri[t * 3 + 1], c = tri[t * 3 + 2];
    const ma = mask[a], mb = mask[b], mc = mask[c], all = ma & mb & mc, any = ma | mb | mc;
    if (all === 63) { near.push(a, b, c); nearSrc.push(t); continue; }
    // No plane crosses the triangle and it lies outside one of them: unchanged. Also a triangle whose bounding box
    // misses the box can be skipped (any vertex outside the same plane).
    if (any !== 63) { outerTSrc[nOut / 3] = t; outerT[nOut++] = a; outerT[nOut++] = b; outerT[nOut++] = c; continue; }
    clipTri(t, a, b, c);
  }
  function edgeVert(u, w, k) {
    const lo = Math.min(u, w), hi = Math.max(u, w), key = lo + ',' + hi + ',' + k;
    let id = eKey.get(key);
    if (id !== undefined) return id;
    const p = planes[k];
    const dl = X(lo, p.axis) - p.val, dh = X(hi, p.axis) - p.val, s = dl / (dl - dh);
    const q = [0, 1, 2].map((i) => X(lo, i) + s * (X(hi, i) - X(lo, i)));
    q[p.axis] = p.val;
    id = addV(q[0], q[1], q[2]); eKey.set(key, id); onP.set(id, 1 << k);
    return id;
  }
  function faceVert(t, j, k, nrm, d0) {
    const key = t + ',' + Math.min(j, k) + ',' + Math.max(j, k);
    let id = fKey.get(key);
    if (id !== undefined) return id;
    const pj = planes[j], pk = planes[k], r = 3 - pj.axis - pk.axis;
    if (pj.axis === pk.axis || Math.abs(nrm[r]) < 1e-9 * Math.hypot(nrm[0], nrm[1], nrm[2])) miss('edge-parallel');
    const q = [0, 0, 0]; q[pj.axis] = pj.val; q[pk.axis] = pk.val;
    q[r] = (d0 - nrm[pj.axis] * pj.val - nrm[pk.axis] * pk.val) / nrm[r];
    id = addV(q[0], q[1], q[2]); fKey.set(key, id); onP.set(id, (1 << j) | (1 << k));
    return id;
  }
  // Clip one triangle: inner piece (convex, Sutherland-Hodgman with shared vertices) and the rest around it
  function clipTri(t, a, b, c) {
    const E = [[a, b], [b, c], [c, a]];
    const pa = [X(a, 0), X(a, 1), X(a, 2)], pb = [X(b, 0), X(b, 1), X(b, 2)], pc = [X(c, 0), X(c, 1), X(c, 2)];
    const e1 = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]], e2 = [pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]];
    const nrm = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const d0 = nrm[0] * pa[0] + nrm[1] * pa[1] + nrm[2] * pa[2];
    // polygon vertex: id (global, or -1 until needed), em = bits of the triangle edges it lies on, pm = box planes
    // it lies on, plus the recipe to create it
    let poly = [{ id: a, em: 5, pm: 0 }, { id: b, em: 3, pm: 0 }, { id: c, em: 6, pm: 0 }];
    const coord = (P, ax) => X(P.id, ax);
    for (let k = 0; k < 6 && poly.length; k++) {
      const p = planes[k];
      const ins = (P) => (P.pm >> k) & 1 ? true : p.s * (coord(P, p.axis) - p.val) > 0;
      const out = [];
      for (let i = 0; i < poly.length; i++) {
        const P = poly[i], Q = poly[(i + 1) % poly.length], iP = ins(P), iQ = ins(Q);
        if (iP) out.push(P);
        if (iP !== iQ) {
          const common = P.em & Q.em;
          if (common) { const ei = common === 1 ? 0 : common === 2 ? 1 : 2; out.push({ id: edgeVert(E[ei][0], E[ei][1], k), em: common, pm: 1 << k }); }
          else {
            const cp = P.pm & Q.pm; if (!cp) miss('segment');
            const j = 31 - Math.clz32(cp);
            out.push({ id: faceVert(t, j, k, nrm, d0), em: 0, pm: (1 << j) | (1 << k) });
          }
        }
      }
      poly = out;
    }
    if (poly.length < 3) { outer.push(a, b, c); outerSrc.push(t); return; }
    // Inner piece: fan triangles
    const n0Near = near.length;
    fan(poly.map((P) => P.id), near);
    for (let i = n0Near; i < near.length; i += 3) nearSrc.push(t);
    // Edges of the inner piece on the box sides: boundary of the inner surface; reversed they bound the rest
    const inEdge = new Set();
    for (let i = 0; i < poly.length; i++) {
      const P = poly[i], Q = poly[(i + 1) % poly.length];
      if (P.pm & Q.pm) { bnd.push(P.id, Q.id); seam.push(Q.id, P.id); }
      else inEdge.add(P.id + '>' + Q.id);
    }
    // Rest of the triangle: its boundary (with the crossing points) minus the inner piece, plus the reversed cut
    const he = new Map();
    for (let ei = 0; ei < 3; ei++) {
      const [u, w] = E[ei];
      const pts = poly.filter((P) => P.em === 1 << ei && P.pm).map((P) => P.id);
      const pu = [X(u, 0), X(u, 1), X(u, 2)];
      pts.sort((i1, i2) => d2(i1, pu) - d2(i2, pu));
      const chain = [u, ...pts, w];
      for (let i = 0; i + 1 < chain.length; i++) if (!inEdge.has(chain[i] + '>' + chain[i + 1])) setOnce(he, chain[i], chain[i + 1]);
    }
    for (let i = 0; i < poly.length; i++) { const P = poly[i], Q = poly[(i + 1) % poly.length]; if (P.pm & Q.pm) setOnce(he, Q.id, P.id); }
    if (!he.size) return;
    // Loops, then triangulate in the plane of the triangle
    const ax = Math.abs(nrm[0]) >= Math.abs(nrm[1]) && Math.abs(nrm[0]) >= Math.abs(nrm[2]) ? 0 : Math.abs(nrm[1]) >= Math.abs(nrm[2]) ? 1 : 2;
    const u2 = (ax + 1) % 3, v2 = (ax + 2) % 3, flip = nrm[ax] < 0;
    const loops = [];
    const used = new Set();
    for (const s of he.keys()) {
      if (used.has(s)) continue;
      const L = []; let v = s, guard = 0;
      while (!used.has(v)) { used.add(v); L.push(v); v = he.get(v); if (v === undefined || ++guard > 1e5) miss('loop'); }
      if (v !== s) miss('loop2');
      loops.push(L);
    }
    const polys = [], ids = [];
    for (const L of loops) { const q = L.map((v) => [X(v, u2), flip ? -X(v, v2) : X(v, v2)]); polys.push(q); ids.push(...L); }
    const tris = W.triangulate(polys, 1e-9);
    for (const [i, j, k] of tris) { outer.push(ids[i], ids[j], ids[k]); outerSrc.push(t); }
  }
  function d2(v, p) { const x = X(v, 0) - p[0], y = X(v, 1) - p[1], z = X(v, 2) - p[2]; return x * x + y * y + z * z; }
  function setOnce(m, u, w) { if (m.has(u)) miss('he'); m.set(u, w); }
  function fan(ids, outArr) {
    const n = ids.length;
    if (n === 3) { outArr.push(ids[0], ids[1], ids[2]); return; }
    const area = (i, j, k) => { const ax = X(j, 0) - X(i, 0), ay = X(j, 1) - X(i, 1), az = X(j, 2) - X(i, 2), bx = X(k, 0) - X(i, 0), by = X(k, 1) - X(i, 1), bz = X(k, 2) - X(i, 2); return Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx); };
    for (let s = 0; s < n; s++) {
      let ok = true;
      for (let i = 1; i + 1 < n; i++) if (area(ids[s], ids[(s + i) % n], ids[(s + i + 1) % n]) < 1e-12) { ok = false; break; }
      if (ok) { for (let i = 1; i + 1 < n; i++) outArr.push(ids[s], ids[(s + i) % n], ids[(s + i + 1) % n]); return; }
    }
    // collinear points: fan from the centre (lies in the plane of the polygon)
    let cx = 0, cy = 0, cz = 0; for (const v of ids) { cx += X(v, 0); cy += X(v, 1); cz += X(v, 2); }
    const m = addV(cx / n, cy / n, cz / n);
    for (let i = 0; i < n; i++) outArr.push(m, ids[i], ids[(i + 1) % n]);
  }

  // Cap faces on the box sides: the boundary of the inner surface (reversed), closed along the box edges
  const pmOf = (v) => (v < n0 ? 0 : onP.get(v) || 0);
  const corners = new Map();
  const cornerId = (ix, iy, iz) => { const key = ix * 4 + iy * 2 + iz; let id = corners.get(key); if (id === undefined) { id = addV(ix ? box.max[0] : box.min[0], iy ? box.max[1] : box.min[1], iz ? box.max[2] : box.min[2]); corners.set(key, id); } return id; };
  const capTri = [];
  const byFace = Array.from({ length: 6 }, () => []);
  for (let i = 0; i < bnd.length; i += 2) {
    const p = bnd[i], q = bnd[i + 1], cm = pmOf(p) & pmOf(q);
    if (!cm || (cm & (cm - 1))) miss('bnd');
    byFace[31 - Math.clz32(cm)].push(q, p); // reversed
  }
  const cornerIn = new Map();
  const needCaps = nOut + outer.length > 0; // the whole mesh inside the box needs no cap
  for (let k = 0; k < 6 && needCaps; k++) {
    const pl = planes[k], a = pl.axis, n = -pl.s; // outward normal along axis a with sign n
    const ua = n > 0 ? (a + 1) % 3 : (a + 2) % 3, va = n > 0 ? (a + 2) % 3 : (a + 1) % 3;
    const u0 = box.min[ua], u1 = box.max[ua], v0 = box.min[va], v1 = box.max[va], Wd = u1 - u0, Ht = v1 - v0;
    const per = (v) => { // position along the perimeter (counter-clockwise seen from outside)
      const u = X(v, ua), w = X(v, va), pm = pmOf(v) & ~(1 << k), j = 31 - Math.clz32(pm), pj = planes[j];
      if (pj.axis === va && pj.s > 0) return u - u0;
      if (pj.axis === ua && pj.s < 0) return Wd + (w - v0);
      if (pj.axis === va && pj.s < 0) return Wd + Ht + (u1 - u);
      return 2 * Wd + Ht + (v1 - w);
    };
    const cornerAt = (ci) => { // 0..3 counter-clockwise from (u0, v0)
      const uu = ci === 1 || ci === 2 ? 1 : 0, vv = ci >= 2 ? 1 : 0, idx = [0, 0, 0];
      idx[a] = pl.s > 0 ? 0 : 1; idx[ua] = uu; idx[va] = vv;
      return cornerId(idx[0], idx[1], idx[2]);
    };
    const E = byFace[k], next = new Map(), hasIn = new Set();
    for (let i = 0; i < E.length; i += 2) { if (next.has(E[i])) miss('cap-next'); next.set(E[i], E[i + 1]); if (hasIn.has(E[i + 1])) miss('cap-in'); hasIn.add(E[i + 1]); }
    const starts = [...next.keys()].filter((v) => !hasIn.has(v));
    const usedV = new Set(), polys = [];
    // open chains: from a start on the box edge to an end on the box edge
    const chains = starts.map((s) => { const L = [s]; usedV.add(s); let v = s; while (next.has(v)) { v = next.get(v); if (usedV.has(v)) miss('chain'); usedV.add(v); L.push(v); } return L; });
    // closed loops
    for (const s of next.keys()) {
      if (usedV.has(s)) continue;
      const L = []; let v = s;
      while (!usedV.has(v)) { usedV.add(v); L.push(v); v = next.get(v); if (v === undefined) miss('cap-loop'); }
      if (v !== s) miss('cap-loop2');
      polys.push(L);
    }
    if (chains.length) {
      const ends = []; chains.forEach((L, i) => { ends.push({ t: per(L[0]), start: true, i }); ends.push({ t: per(L[L.length - 1]), start: false, i }); });
      const P = 2 * (Wd + Ht), cT = [0, Wd, Wd + Ht, 2 * Wd + Ht];
      const done = new Set();
      for (let i0 = 0; i0 < chains.length; i0++) {
        if (done.has(i0)) continue;
        const L = []; let i = i0, guard = 0;
        do {
          done.add(i); L.push(...chains[i]);
          const te = per(chains[i][chains[i].length - 1]);
          // next start counter-clockwise along the perimeter
          let best = null, bd = Infinity;
          for (const e of ends) { if (e.i === i && !e.start) continue; const dt = ((e.t - te) % P + P) % P; if (dt > 0 && dt < bd) { bd = dt; best = e; } }
          if (!best || !best.start) miss('walk');
          const passed = [];
          for (let ci = 0; ci < 4; ci++) { const dt = ((cT[ci] - te) % P + P) % P; if (dt > 0 && dt < bd) passed.push([dt, ci]); }
          passed.sort((x, y) => x[0] - y[0]);
          for (const [, ci] of passed) L.push(cornerAt(ci));
          i = best.i;
          if (++guard > chains.length + 1) miss('walk2');
        } while (i !== i0);
        polys.push(L);
      }
    } else {
      // no line reaches the box edge: the whole side is either inside the solid or outside
      const c0 = [0, 0, 0]; c0[a] = pl.val; c0[ua] = u0; c0[va] = v0;
      const ck = c0.join(','); if (!cornerIn.has(ck)) cornerIn.set(ck, pointInside(ref.pos, ref.tri, c0));
      if (cornerIn.get(ck)) polys.push([cornerAt(0), cornerAt(1), cornerAt(2), cornerAt(3)]);
    }
    if (!polys.length) continue;
    const p2 = [], ids = [];
    for (const L of polys) { p2.push(L.map((v) => [X(v, ua), X(v, va)])); ids.push(...L); }
    for (const [i, j, m] of W.triangulate(p2, 1e-9)) capTri.push(ids[i], ids[j], ids[m]);
  }
  // The caps must close the inner surface exactly: every cap edge meets a reversed cap edge or a boundary edge of
  // the surface, and every boundary edge meets a cap edge. A surface that folds through itself near a box side
  // can make the side regions ambiguous; then the caller picks another box.
  if (capTri.length || bnd.length) {
    const ek = (p, q) => p * 4294967296 + q, cnt = new Map();
    const put = (p, q) => { const k = ek(p, q); cnt.set(k, (cnt.get(k) || 0) + 1); };
    for (let i = 0; i < capTri.length; i += 3) { put(capTri[i], capTri[i + 1]); put(capTri[i + 1], capTri[i + 2]); put(capTri[i + 2], capTri[i]); }
    for (let i = 0; i < bnd.length; i += 2) put(bnd[i], bnd[i + 1]);
    for (const [k, n] of cnt) { const p = Math.floor(k / 4294967296), q = k - p * 4294967296; if (n !== 1 || cnt.get(ek(q, p)) !== 1) miss('cap-check'); }
  }
  // Compact inner part
  const nTot = n0 + NP.length / 3;
  const allPos = new Float32Array(nTot * 3); allPos.set(pos); allPos.set(NP, n0 * 3);
  const loc = new Int32Array(nTot).fill(-1), map = [];
  const nt = new Uint32Array(near.length + capTri.length);
  let o = 0;
  for (const src of [near, capTri]) for (let i = 0; i < src.length; i++) { const v = src[i]; let l = loc[v]; if (l < 0) { l = loc[v] = map.length; map.push(v); } nt[o++] = l; }
  const np = new Float32Array(map.length * 3);
  for (let i = 0; i < map.length; i++) { const v = map[i]; np[i * 3] = allPos[v * 3]; np[i * 3 + 1] = allPos[v * 3 + 1]; np[i * 3 + 2] = allPos[v * 3 + 2]; }
  const outAll = new Uint32Array(nOut + outer.length); outAll.set(outerT.subarray(0, nOut)); outAll.set(outer, nOut);
  const srcOut = new Uint32Array(outAll.length / 3); srcOut.set(outerTSrc.subarray(0, nOut / 3)); srcOut.set(outerSrc, nOut / 3);
  // cap triangles of the inner piece have no source: -1
  const srcNear = new Int32Array(nt.length / 3).fill(-1); srcNear.set(nearSrc);
  return { pos: allPos, outer: outAll, near: { pos: np, tri: nt, map }, planes, box, seam, nNear: near.length / 3, srcOut, srcNear };
}

const pkey = (x, y, z) => x + ',' + y + ',' + z;
// Triangles of the inner result that lie on a box side (cap faces): all three vertices exactly on the same side
function onPlaneBits(planes, x, y, z) { let m = 0; const q = [x, y, z]; for (let k = 0; k < 6; k++) if (q[planes[k].axis] === planes[k].val) m |= 1 << k; return m; }

// Put the outer rest and the inner results back together. pieces: [{ clip, mesh }] where mesh = getMesh() of the
// boolean result of clip.near (for the boxes in the order they were cut; outer = the rest after the last box).
// Returns { pos, tri } with unused vertices dropped, or throws LocalMiss if the seams do not match.
export function stitch(allPos, outer, pieces) {
  const extra = [];
  const tris = [outer];
  let nV = allPos.length / 3;
  for (const { clip, mesh } of pieces) {
    const vp = mesh.vertProperties, npr = mesh.numProp, tv = mesh.triVerts, n = vp.length / npr;
    // seam vertices of this box (new vertices on its sides) by position
    const seamPos = new Map();
    for (let i = 0; i < clip.seam.length; i++) { const v = clip.seam[i]; seamPos.set(pkey(allPos[v * 3], allPos[v * 3 + 1], allPos[v * 3 + 2]), v); }
    const g = new Int32Array(n).fill(-1), bits = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const x = vp[i * npr], y = vp[i * npr + 1], z = vp[i * npr + 2];
      bits[i] = onPlaneBits(clip.planes, x, y, z);
      if (bits[i]) { const s = seamPos.get(pkey(x, y, z)); if (s !== undefined) g[i] = s; }
    }
    const out = [], innerSeam = new Map(), edgeTri = new Map();
    for (let t = 0; t < tv.length; t += 3) {
      const a = tv[t], b = tv[t + 1], c = tv[t + 2];
      if (bits[a] & bits[b] & bits[c]) continue; // cap face
      for (const v of [a, b, c]) if (g[v] < 0) { if (bits[v]) miss('seam-vertex'); g[v] = nV++; extra.push(vp[v * npr], vp[v * npr + 1], vp[v * npr + 2]); }
      out.push(g[a], g[b], g[c]);
      for (const [p, q] of [[a, b], [b, c], [c, a]]) if (bits[p] & bits[q]) { const k = g[p] + '>' + g[q]; innerSeam.set(k, (innerSeam.get(k) || 0) + 1); edgeTri.set(k, out.length / 3 - 1); }
    }
    restoreSeamVertices(clip, allPos, extra, out, innerSeam, edgeTri);
    // every edge of the rest along the cut must meet exactly one opposite edge of the inner result
    let nOuter = 0;
    for (let i = 0; i < clip.seam.length; i += 2) {
      nOuter++;
      const k = clip.seam[i + 1] + '>' + clip.seam[i];
      const c = innerSeam.get(k); if (c !== 1) miss('seam-edge'); innerSeam.set(k, 0);
    }
    for (const c of innerSeam.values()) if (c) miss('seam-extra');
    tris.push(Uint32Array.from(out));
  }
  // compact
  const total = tris.reduce((s, t) => s + t.length, 0);
  const tri = new Uint32Array(total);
  const remap = new Int32Array(nV).fill(-1);
  let nv = 0, o = 0;
  const posOut = new Float32Array(nV * 3);
  const P = (v, k) => (v < allPos.length / 3 ? allPos[v * 3 + k] : extra[(v - allPos.length / 3) * 3 + k]);
  for (const T of tris) for (let i = 0; i < T.length; i++) {
    const v = T[i]; let r = remap[v];
    if (r < 0) { r = remap[v] = nv++; posOut[r * 3] = P(v, 0); posOut[r * 3 + 1] = P(v, 1); posOut[r * 3 + 2] = P(v, 2); }
    tri[o++] = r;
  }
  return { pos: posOut.slice(0, nv * 3), tri };
}

// The geometry kernel may drop vertices of the inner result that lie on a straight line on a flat face (for
// example where a box side crosses a flat cut face), so one inner edge spans several seam edges of the rest. Put
// those vertices back: the inner triangle along such an edge is split at the seam vertices of the rest, after
// checking that they lie on the edge. Seam vertices of the rest that coincide with an end of the edge (two crossings
// rounded to the same float position, where many thin triangles meet the box side) count as lying on it; the split
// then adds a triangle without area, which keeps the mesh closed. Edges that cannot be explained this way are left
// for the seam check.
function restoreSeamVertices(clip, allPos, extra, out, innerSeam, edgeTri) {
  const seam = clip.seam, want = new Set(), next = new Map();
  for (let i = 0; i < seam.length; i += 2) { want.add(seam[i + 1] + '>' + seam[i]); next.set(seam[i], seam[i + 1]); }
  const n0 = allPos.length / 3;
  const P = (v, k) => (v < n0 ? allPos[v * 3 + k] : extra[(v - n0) * 3 + k]);
  for (const [k, cnt] of [...innerSeam]) {
    if (cnt !== 1 || want.has(k)) continue;
    const [p, q] = k.split('>').map(Number);
    // walk the rest's seam from q to p: q -> x1 -> ... -> xk -> p
    const mid = []; let x = next.get(q);
    while (x !== undefined && x !== p && mid.length < 256) { mid.push(x); x = next.get(x); }
    if (x !== p || !mid.length) continue;
    const ex = P(q, 0) - P(p, 0), ey = P(q, 1) - P(p, 1), ez = P(q, 2) - P(p, 2), L2 = ex * ex + ey * ey + ez * ez;
    if (!(L2 > 0)) continue;
    const onEdge = mid.every((v) => {
      const dx = P(v, 0) - P(p, 0), dy = P(v, 1) - P(p, 1), dz = P(v, 2) - P(p, 2), t = (dx * ex + dy * ey + dz * ez) / L2;
      const cx = dy * ez - dz * ey, cy = dz * ex - dx * ez, cz = dx * ey - dy * ex;
      return t >= -1e-6 && t <= 1 + 1e-6 && (cx * cx + cy * cy + cz * cz) / L2 < 1e-10 + 1e-8 * L2;
    });
    if (!onEdge) continue;
    const t = edgeTri.get(k), tri = [out[t * 3], out[t * 3 + 1], out[t * 3 + 2]];
    const j = tri.findIndex((v, i) => v === p && tri[(i + 1) % 3] === q); if (j < 0) continue;
    const c = tri[(j + 2) % 3];
    // from p to q: p, xk, ..., x1, q
    const chain = [p, ...mid.slice().reverse(), q];
    out[t * 3] = chain[0]; out[t * 3 + 1] = chain[1]; out[t * 3 + 2] = c;
    for (let i = 1; i < chain.length - 1; i++) out.push(chain[i], chain[i + 1], c);
    innerSeam.delete(k);
    for (let i = 0; i < chain.length - 1; i++) { const e = chain[i] + '>' + chain[i + 1]; innerSeam.set(e, (innerSeam.get(e) || 0) + 1); }
  }
}

// Connected pieces of a closed mesh (by shared vertices): label per triangle, number of pieces
export function pieces(tri, nV) {
  const par = new Int32Array(nV); for (let i = 0; i < nV; i++) par[i] = i;
  const find = (x) => { while (par[x] !== x) { par[x] = par[par[x]]; x = par[x]; } return x; };
  for (let i = 0; i < tri.length; i += 3) { const a = find(tri[i]), b = find(tri[i + 1]), c = find(tri[i + 2]); if (a !== b) par[a] = b; const b2 = find(b); if (c !== b2) par[c] = b2; }
  const id = new Int32Array(nV).fill(-1); let n = 0;
  const lab = new Int32Array(tri.length / 3);
  for (let t = 0; t < lab.length; t++) { const r = find(tri[t * 3]); if (id[r] < 0) id[r] = n++; lab[t] = id[r]; }
  return { lab, n };
}

// Mesh as plain arrays with the few methods the cutting code needs from a Manifold
export class MeshArrays {
  constructor(pos, tri) { this.pos = pos; this.tri = tri; }
  getMesh() { return { numProp: 3, vertProperties: this.pos, triVerts: this.tri }; }
  numTri() { return this.tri.length / 3; }
  isEmpty() { return this.tri.length === 0; }
  volume() { return meshVolume(this.pos, this.tri); }
  boundingBox() {
    const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity], p = this.pos;
    for (let i = 0; i < p.length; i += 3) for (let k = 0; k < 3; k++) { const v = p[i + k]; if (v < mn[k]) mn[k] = v; if (v > mx[k]) mx[k] = v; }
    return { min: mn, max: mx };
  }
  delete() {}
}
