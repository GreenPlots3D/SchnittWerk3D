import { repairMesh } from './repair.js';
import { tl } from './i18n.js';
// ===== Geometry core (manifold-3d only, no DOM) =====
// All coordinates in mm, Z = up (print direction).
let W = null; // manifold wasm module
export function initCore(wasm) { W = wasm; }

// ---- Vector helpers ----
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

// Orthonormal basis (u, v, w) with w = given direction, right-handed
export function basisFromW(w) {
  w = norm(w);
  const ref = Math.abs(w[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const u = norm(cross(ref, w));
  const v = cross(w, u);
  return { u, v, w };
}
// World -> frame (rows u,v,w); Manifold Mat4 is column-major
export function worldToFrame(b, origin = [0, 0, 0]) {
  const t = [-dot(b.u, origin), -dot(b.v, origin), -dot(b.w, origin)];
  return [b.u[0], b.v[0], b.w[0], 0, b.u[1], b.v[1], b.w[1], 0, b.u[2], b.v[2], b.w[2], 0, t[0], t[1], t[2], 1];
}
export function frameToWorld(b, origin = [0, 0, 0]) {
  return [b.u[0], b.u[1], b.u[2], 0, b.v[0], b.v[1], b.v[2], 0, b.w[0], b.w[1], b.w[2], 0, origin[0], origin[1], origin[2], 1];
}

// Fixed views for contour drawing: u = right, v = up, w = view axis
export const VIEWS = {
  top:   { u: [1, 0, 0], v: [0, 1, 0], w: [0, 0, 1], label: tl('Draufsicht (von oben)') },
  front: { u: [1, 0, 0], v: [0, 0, 1], w: [0, -1, 0], label: tl('Vorderansicht') },
  side:  { u: [0, 1, 0], v: [0, 0, 1], w: [1, 0, 0], label: tl('Seitenansicht') },
};
// A drawing view is either a key from VIEWS or a free frame {u, v, w} (orthonormal, u × v = w)
export function viewFrame(view) { return typeof view === 'string' ? VIEWS[view] : view; }

// ---- Import: triangle soup -> Manifold ----
// positions: Float32Array (x,y,z per vertex, 3 vertices per triangle, not indexed)
export function manifoldFromTriangles(positions, weldTol = 1e-4) {
  // Weld vertices via a hash table of quantised coordinates (fast even for millions of triangles)
  const nTri = Math.floor(positions.length / 9);
  const nC = nTri * 3;
  let cap = 1; while (cap < nC * 2) cap <<= 1;
  const mask = cap - 1;
  const table = new Int32Array(cap).fill(-1);
  const qx = new Int32Array(nC), qy = new Int32Array(nC), qz = new Int32Array(nC);
  const verts = new Float32Array(nC * 3);
  let nV = 0;
  const q = 1 / weldTol;
  const tri = new Uint32Array(nC);
  let k = 0;
  const idx = [0, 0, 0];
  for (let t = 0; t < nTri; t++) {
    for (let c = 0; c < 3; c++) {
      const o = t * 9 + c * 3;
      const x = positions[o], y = positions[o + 1], z = positions[o + 2];
      const ix = Math.round(x * q) | 0, iy = Math.round(y * q) | 0, iz = Math.round(z * q) | 0;
      let h = (Math.imul(ix, 73856093) ^ Math.imul(iy, 19349663) ^ Math.imul(iz, 83492791)) & mask;
      let found = -1;
      for (;;) {
        const v = table[h];
        if (v < 0) break;
        if (qx[v] === ix && qy[v] === iy && qz[v] === iz) { found = v; break; }
        h = (h + 1) & mask;
      }
      if (found < 0) { found = nV++; table[h] = found; qx[found] = ix; qy[found] = iy; qz[found] = iz; verts[found * 3] = x; verts[found * 3 + 1] = y; verts[found * 3 + 2] = z; }
      idx[c] = found;
    }
    if (idx[0] === idx[1] || idx[1] === idx[2] || idx[0] === idx[2]) continue;
    tri[k++] = idx[0]; tri[k++] = idx[1]; tri[k++] = idx[2];
  }
  const vArr = verts.slice(0, nV * 3), tArr = tri.slice(0, k);
  const mesh = new W.Mesh({ numProp: 3, vertProperties: vArr, triVerts: tArr });
  mesh.merge();
  let m = null;
  try { m = new W.Manifold(mesh); if (m.isEmpty()) { m.delete(); m = null; } } catch (e) { m = null; }
  if (m && m.volume() < 0) {
    // closed, but all faces point inward: flip
    m.delete(); for (let i = 0; i < tArr.length; i += 3) { const x = tArr[i + 1]; tArr[i + 1] = tArr[i + 2]; tArr[i + 2] = x; }
    const mm = new W.Mesh({ numProp: 3, vertProperties: vArr, triVerts: tArr }); mm.merge();
    m = new W.Manifold(mm); m.repairReport = { inverted: true };
  }
  if (m) return m;
  // Not closed or broken: repair automatically
  const r = repairMesh(vArr, tArr);
  const mesh2 = new W.Mesh({ numProp: 3, vertProperties: r.verts, triVerts: r.tri });
  mesh2.merge();
  try { m = new W.Manifold(mesh2); }
  catch (e) {
    throw new Error(tl('Das Modell hat Fehler, die sich nicht automatisch reparieren ließen. Bitte vorher reparieren, z. B. mit Microsoft 3D Builder, Meshmixer oder der Reparatur-Funktion deines Slicers. Details: {msg}', { msg: e.message || e }));
  }
  if (m.isEmpty()) throw new Error(tl('Das Modell ist leer oder nicht geschlossen.'));
  m.repairReport = r.report;
  return m;
}

// Simplify very dense meshes until at most maxTri triangles remain. The tolerance starts small (0.01 % of the
// diagonal) and is raised only as far as needed.
export function simplifyToBudget(m, maxTri) {
  if (m.numTri() <= maxTri) return { m, tol: 0, changed: false };
  const b = bbox(m);
  const diag = Math.hypot(...b.size);
  let tol = diag * 0.0001;
  let s = null;
  for (let i = 0; i < 8; i++) {
    if (s) s.delete();
    s = m.simplify(tol);
    if (s.numTri() <= maxTri) break;
    tol *= 1.8;
  }
  // Simplification turns flat areas into huge triangles, which makes fine painting and smooth separation lines
  // impossible. Long edges are therefore subdivided again (the shape stays the same).
  try {
    let L = Math.sqrt((2 * s.surfaceArea()) / maxTri) * 2.5;
    for (let i = 0; i < 4; i++) {
      const r = s.refineToLength(L);
      if (r.numTri() <= maxTri * 1.6) { s.delete(); s = r; break; }
      r.delete(); L *= 1.4;
    }
  } catch (e) { /* older library: continue without subdivision */ }
  return { m: s, tol, changed: true };
}

export function toMeshArrays(m) {
  const mesh = m.getMesh();
  const np = mesh.numProp;
  const vp = mesh.vertProperties;
  const pos = new Float32Array((vp.length / np) * 3);
  for (let i = 0, j = 0; i < vp.length; i += np, j += 3) { pos[j] = vp[i]; pos[j + 1] = vp[i + 1]; pos[j + 2] = vp[i + 2]; }
  return { positions: pos, indices: mesh.triVerts };
}

// Binary STL from Manifold
export function toSTL(m, name = 'teil') {
  const { positions: p, indices: t } = toMeshArrays(m);
  return toSTLArrays(p, t, name);
}
export function toSTLArrays(p, t, name = 'teil') {
  const n = t.length / 3;
  const buf = new ArrayBuffer(84 + n * 50);
  const dv = new DataView(buf);
  const hdr = ('Schnittwerk ' + name).slice(0, 79);
  for (let i = 0; i < hdr.length; i++) dv.setUint8(i, hdr.charCodeAt(i) & 0x7f);
  dv.setUint32(80, n, true);
  let o = 84;
  for (let i = 0; i < n; i++) {
    const a = t[i * 3] * 3, b = t[i * 3 + 1] * 3, c = t[i * 3 + 2] * 3;
    const A = [p[a], p[a + 1], p[a + 2]], B = [p[b], p[b + 1], p[b + 2]], C = [p[c], p[c + 1], p[c + 2]];
    const nn = norm(cross(sub(B, A), sub(C, A)));
    for (const v of [nn, A, B, C]) { dv.setFloat32(o, v[0], true); dv.setFloat32(o + 4, v[1], true); dv.setFloat32(o + 8, v[2], true); o += 12; }
    dv.setUint16(o, 0, true); o += 2;
  }
  return buf;
}

export function bbox(m) {
  const b = m.boundingBox();
  return { min: [...b.min], max: [...b.max], size: [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]] };
}

// ---- Cylinder with arbitrary axis ----
function cylinderAlong(center, axis, length, radius, segs = 32) {
  const b = basisFromW(axis);
  const c = W.Manifold.cylinder(length, radius, radius, segs, true);
  const r = c.transform(frameToWorld(b, center));
  c.delete();
  return r;
}

// Keying: a flat on one side ("D shape"). Returns the block subtracted from the pin or hole: everything farther
// than d from the axis in direction u (local x axis of the basis of axis). The hole gets its flat moved outward
// by the clearance, so the pin fits in only one orientation.
export function keySlab(center, axis, d, R, len) {
  const b = basisFromW(axis);
  const c = W.Manifold.cube([2 * R + 2, 4 * R + 4, len], false).translate([d, -2 * R - 2, -len / 2]);
  const r = c.transform(frameToWorld(b, center)); c.delete();
  return r;
}
const keyDepth = (r) => 0.6 * r; // distance of the flat from the axis: removes a good quarter of the width

// ---- Rectangular pin ----
// Frame of a rectangular pin: x = dir (long side), y = axis × dir, z = axis. dir is made perpendicular to the axis;
// without one, the x axis of basisFromW is used.
export function rectFrame(axis, dir) {
  const w = norm(axis);
  let u = dir ? sub(dir, mul(w, dot(dir, w))) : null;
  if (!u || Math.hypot(u[0], u[1], u[2]) < 1e-6) u = basisFromW(w).u;
  u = norm(u);
  return { u, v: cross(w, u), w };
}
// Slope of the side walls (mm inwards per mm of height), limited so the tip keeps at least a quarter of the
// smaller side
export function rectSlope(o) {
  const k = Math.tan(Math.max(0, Math.min(30, o.taper || 0)) * Math.PI / 180);
  const h = o.length / 2;
  return h > 0 ? Math.min(k, (0.75 * Math.min(o.hx, o.hy)) / h) : k;
}
// Solid along the axis from a0 to a1 (measured from p): half sizes hx, hy up to a = 0, above that the walls lean
// inwards by k per mm (k = 0: straight box)
function rectPrism(p, axis, dir, a0, a1, hx, hy, k = 0) {
  const F = rectFrame(axis, dir), parts = [];
  const seg = (b0, b1, top) => {
    if (!(b1 > b0)) return;
    const s0 = [hx - k * Math.max(0, b0), hy - k * Math.max(0, b0)];
    const sc = top ? [Math.max(0.01, (hx - k * b1) / s0[0]), Math.max(0.01, (hy - k * b1) / s0[1])] : [1, 1];
    const cs = W.CrossSection.square([2 * s0[0], 2 * s0[1]], true);
    const e = cs.extrude(b1 - b0, 0, 0, sc); cs.delete();
    parts.push(e.translate([0, 0, b0])); e.delete();
  };
  if (k > 0) { seg(a0, Math.min(0, a1), false); seg(Math.max(0, a0), a1, true); } else seg(a0, a1, false);
  const loc = parts.length === 1 ? parts[0] : W.Manifold.union(parts);
  if (parts.length > 1) parts.forEach((m) => m.delete());
  const r = loc.transform(frameToWorld(F, p)); loc.delete();
  return r;
}

// Checks whether a cylinder lies completely inside the solid (volume comparison)
function fullyInside(body, center, axis, length, radius) {
  const c = cylinderAlong(center, axis, length, radius, 16);
  const vc = c.volume();
  const i = body.intersect(c);
  const vi = i.volume();
  c.delete(); i.delete();
  return vi >= vc * 0.995;
}

// Point in polygon (EvenOdd) for contours from CrossSection.toPolygons()
function pointInPolys(pt, polys) {
  let inside = false;
  for (const poly of polys) {
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
      if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

// Evenly spread selection (farthest point sampling)
function pickSpread(cands, n, minDist) {
  if (!cands.length || n <= 0) return [];
  const cen = mul(cands.reduce((s, c) => add(s, c.p), [0, 0, 0]), 1 / cands.length);
  const picked = [];
  if (n === 1) {
    let best = cands[0], bd = Infinity;
    for (const c of cands) { const d = dot(sub(c.p, cen), sub(c.p, cen)); if (d < bd) { bd = d; best = c; } }
    return [best];
  }
  let first = cands[0], fd = -1;
  for (const c of cands) { const d = dot(sub(c.p, cen), sub(c.p, cen)) - (c.score || 0); if (d > fd) { fd = d; first = c; } }
  picked.push(first);
  while (picked.length < n) {
    let best = null, bd = -1;
    for (const c of cands) {
      let d = Infinity;
      for (const p of picked) d = Math.min(d, Math.hypot(...sub(c.p, p.p)));
      if (d > bd) { bd = d; best = c; }
    }
    if (!best || bd < minDist) break;
    picked.push(best);
  }
  return picked;
}

// ---- Apply connectors ----
// pins: [{p:[x,y,z], axis:[..] (points from A to B)}]
// opts: {mode:'dowel'|'peg', radius, length, tol, depthExtra}
// pin.embed (optional): how deep the pin is anchored in A. On curved cut faces the surface is not level with
// pin.p everywhere, so the pin is anchored deeper there. The hole in B always covers the whole pin including
// clearance, also the anchored part, so no material of B is ever in the way, whatever the shape of the cut face.
function applyConnectors(A, B, pins, o) {
  const T = connectorTools(A, B, pins, o);
  const zone = T.groups.length && o.wantZone ? W.Manifold.union(T.groups.map((g) => g.zone)) : null;
  T.groups.forEach((g) => { if (g.zone) g.zone.delete(); g.zone = null; });
  const r = applyTools(A, B, T.groups, o);
  return { ...r, dowel: connectorDowel(pins, o), screws: T.screws, zone };
}
// The shapes of every connector, one group per pin: holes in A only (holesA), holes in B (and in A for dowels and
// magnets), pegs added to A, inserts for the collision check, and with o.wantZone the zone it changes (grown
// convex hull, for removing it later). A and B are only needed for screws without a precomputed plan.
export function connectorTools(A, B, pins, o) {
  const groups = [], screws = [];
  const rh = o.radius + o.tol;
  pins.forEach((pin, i) => {
    const holes = [], pegs = [], inserts = [], holesA = [];
    const emb = Math.max(1, pin.embed || 0);
    if (o.mode === 'screw') {
      const pl = (o.screwPlan && o.screwPlan[i]) || screwPlan(A, B, pin, o);
      const g = screwShapes(pin, o, pl);
      holesA.push(...g.ha); holes.push(...g.hb); inserts.push(...g.inserts); screws.push(pl);
    } else if (o.mode === 'dowel') {
      const L = o.length + 2 * o.depthExtra + 2 * Math.max(0, emb - 1);
      let hole = cylinderAlong(pin.p, pin.axis, L, rh);
      if (o.key) { const k = keySlab(pin.p, pin.axis, keyDepth(o.radius) + o.tol, rh, L + 2); const h2 = hole.subtract(k); hole.delete(); k.delete(); hole = h2; }
      holes.push(hole);
      let ins = cylinderAlong(pin.p, pin.axis, o.length, o.radius, 24);
      if (o.key) { const k = keySlab(pin.p, pin.axis, keyDepth(o.radius), o.radius, o.length + 2); const i2 = ins.subtract(k); ins.delete(); k.delete(); ins = i2; }
      inserts.push({ m: ins, both: true });
    } else if (o.mode === 'magnet') {
      // Blind holes in both parts, each magnet height + tolerance deep, measured from the cut face. On a
      // slightly curved face (amin/amax: how far it rises and falls around the magnet) each hole starts where
      // its part recedes the most, so each magnet sits fully in material and the two magnets face each other
      // straight, at most that far apart.
      const d = o.length + o.tol * 2;
      const lo = Math.min(0, pin.amin || 0) - d, hi = Math.max(0, pin.amax || 0) + d;
      holes.push(cylinderAlong(add(pin.p, mul(pin.axis, (lo + hi) / 2)), pin.axis, hi - lo, rh));
      inserts.push({ m: cylinderAlong(add(pin.p, mul(pin.axis, lo + o.length / 2 + 0.02)), pin.axis, o.length, o.radius, 24), both: true });
      inserts.push({ m: cylinderAlong(add(pin.p, mul(pin.axis, hi - o.length / 2 - 0.02)), pin.axis, o.length, o.radius, 24), both: true });
    } else if (o.mode === 'ball' || o.mode === 'swivel') {
      // Joints: ball or pivot pin fixed to A, slotted to snap in; B gets the socket
      const g = jointShapes(pin, o, emb);
      pegs.push(g.peg); holes.push(g.hole);
    } else if (o.mode === 'square') {
      // Rectangular pin fixed to A, sticking out length/2 towards B, side walls leaning inwards by the taper angle.
      // The hole in B is the same shape grown by the clearance and covers the anchored part too (as for round pins).
      const k = rectSlope(o), half = o.length / 2;
      pegs.push(rectPrism(pin.p, pin.axis, pin.dir, -emb, half, o.hx, o.hy, k));
      holes.push(rectPrism(pin.p, pin.axis, pin.dir, -emb - o.tol, half + o.depthExtra, o.hx + o.tol, o.hy + o.tol, k));
      inserts.push({ m: rectPrism(pin.p, pin.axis, pin.dir, -emb, half, o.hx, o.hy, k), both: false });
    } else {
      // Pin fixed to A (pointing towards B), hole in B over the full pin length
      const half = o.length / 2;
      const a0 = -emb, a1 = half, h0 = -emb - o.tol, h1 = half + o.depthExtra;
      let peg = cylinderAlong(add(pin.p, mul(pin.axis, (a0 + a1) / 2)), pin.axis, a1 - a0, o.radius);
      let hole = cylinderAlong(add(pin.p, mul(pin.axis, (h0 + h1) / 2)), pin.axis, h1 - h0, rh);
      if (o.key) {
        // flatten the whole pin (including the anchored part, otherwise it interferes with the hole in B on
        // curved cut faces)
        const kp = keySlab(add(pin.p, mul(pin.axis, (a0 + a1) / 2)), pin.axis, keyDepth(o.radius), o.radius, a1 - a0 + 2), p2 = peg.subtract(kp); peg.delete(); kp.delete(); peg = p2;
        const kh = keySlab(add(pin.p, mul(pin.axis, (h0 + h1) / 2)), pin.axis, keyDepth(o.radius) + o.tol, rh, h1 - h0 + 2), q2 = hole.subtract(kh); hole.delete(); kh.delete(); hole = q2;
      }
      pegs.push(peg);
      holes.push(hole);
      let ins = cylinderAlong(add(pin.p, mul(pin.axis, (a0 + a1) / 2)), pin.axis, a1 - a0, o.radius, 24);
      if (o.key) { const k = keySlab(add(pin.p, mul(pin.axis, (a0 + a1) / 2)), pin.axis, keyDepth(o.radius), o.radius, a1 - a0 + 2); const i2 = ins.subtract(k); ins.delete(); k.delete(); ins = i2; }
      inserts.push({ m: ins, both: false });
    }
    const zone = o.wantZone ? zoneHull([...holes, ...pegs, ...inserts.map((x) => x.m), ...holesA]) : null;
    groups.push({ holes, pegs, inserts, holesA, zone });
  });
  return { groups, screws: screws.length ? screws : null };
}
// Apply connector groups to A and B (both consumed). Frees the shapes of the groups (not their zones).
export function applyTools(A, B, groups, o) {
  const holes = groups.flatMap((g) => g.holes), pegs = groups.flatMap((g) => g.pegs), inserts = groups.flatMap((g) => g.inserts), holesA = groups.flatMap((g) => g.holesA);
  let a = A, b = B;
  if (holesA.length) { const H = W.Manifold.union(holesA); const a2 = a.subtract(H); a.delete(); a = a2; H.delete(); holesA.forEach((h) => h.delete()); }
  if (holes.length) {
    const H = W.Manifold.union(holes);
    const b2 = b.subtract(H); b.delete(); b = b2;
    if (o.mode === 'dowel' || o.mode === 'magnet') { const a2 = a.subtract(H); a.delete(); a = a2; }
    H.delete();
  }
  if (pegs.length) { const P = W.Manifold.union(pegs); const a2 = a.add(P); a.delete(); a = a2; P.delete(); }
  holes.forEach((h) => h.delete()); pegs.forEach((p) => p.delete());
  // Safety check: anything inserted into a hole must not collide with any part (volume comparison)
  let clashes = 0;
  if (inserts.length && !o.skipClash) {
    const test = (m, list) => { if (!list.length) return 0; const U = W.Manifold.union(list.map((x) => x.m)); const v = U.volume(); const I = m.intersect(U); const c = I.volume(); I.delete(); U.delete(); return c > 0.01 * v ? c : 0; };
    clashes = test(b, inserts) + test(a, inserts.filter((x) => x.both));
  }
  inserts.forEach((x) => x.m.delete());
  return { A: a, B: b, clashes };
}
// Sample dowel for the parts list (a plain cylinder would not fit keyed holes)
export function connectorDowel(pins, o) {
  if (o.mode !== 'dowel' || !pins.length) return null;
  let dowel = W.Manifold.cylinder(o.length, o.radius, o.radius, 32, false);
  if (o.key) { const k = W.Manifold.cube([2 * o.radius, 4 * o.radius, o.length + 2], false).translate([keyDepth(o.radius), -2 * o.radius, -1]); const d2 = dowel.subtract(k); dowel.delete(); k.delete(); dowel = d2; }
  return dowel;
}
// Convex hull around the given solids, grown by g in every direction (each vertex is replaced by the corners of a
// cube of half size g). Used as the zone in which a connector changed the parts.
export function zoneHull(list, g = 0.6) {
  const pts = [];
  for (const m of list) {
    const fm = m.getMesh(), v = fm.vertProperties, np = fm.numProp;
    for (let i = 0; i < v.length; i += np) for (let k = 0; k < 8; k++) pts.push([v[i] + (k & 1 ? g : -g), v[i + 1] + (k & 2 ? g : -g), v[i + 2] + (k & 4 ? g : -g)]);
  }
  return W.Manifold.hull(pts);
}

// ---- Screw connector ----
// Socket head cap screw (ISO 4762) through part A, held in part B either by a hex nut (ISO 4032) pushed in from
// the side or by a heat-set threaded insert pressed in from the cut face. Local axis: z = pin.axis (A to B),
// 0 = cut face, head side negative. Insert holes use the usual recommended hole sizes without clearance (the
// insert melts into the wall).
export const SCREW_SIZES = {
  3: { head: 5.5, headH: 3, nutF: 5.5, nutH: 2.4, insD: 4.0, insL: 5.7 },
  4: { head: 7, headH: 4, nutF: 7, nutH: 3.2, insD: 5.6, insL: 8.1 },
  5: { head: 8.5, headH: 5, nutF: 8, nutH: 4, insD: 6.4, insL: 9.5 },
};
export const SCREW_LENGTHS = [6, 8, 10, 12, 16, 20, 25, 30, 35, 40, 45, 50, 60, 70, 80];
// clamp: material between the screw head and the cut face
export function screwDims(o, clamp = o.screw.clamp, kind = o.screw.kind) {
  const d = o.screw.m, s = SCREW_SIZES[d] || SCREW_SIZES[3], t = o.tol;
  const rClear = d / 2 + t + 0.05, rHead = s.head / 2 + t + 0.25;
  const n0 = Math.max(o.wall + 1, d); // material between cut face and nut
  const nutT = s.nutH + 2 * t, nutF = s.nutF + 2 * t, rNut = nutF / 2 / Math.cos(Math.PI / 6);
  const need = kind === 'insert' ? clamp + 0.75 * s.insL : clamp + n0 + s.nutH;
  const len = SCREW_LENGTHS.find((x) => x >= need - 0.01) || Math.ceil(need);
  const depthB = Math.max(kind === 'insert' ? s.insL + 1 : n0 + nutT, len - clamp + 1);
  return { d, s, kind, clamp, rClear, rHead, n0, nutT, nutF, rNut, rIns: s.insD / 2, len, depthB, rMax: kind === 'insert' ? s.insD / 2 : rNut };
}
// axial extent of a solid relative to a point along a direction
function extentAlong(m, p, dir) {
  const g = m.getMesh(), v = g.vertProperties, n = g.numProp;
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < v.length; i += n) { const z = (v[i] - p[0]) * dir[0] + (v[i + 1] - p[1]) * dir[1] + (v[i + 2] - p[2]) * dir[2]; if (z < lo) lo = z; if (z > hi) hi = z; }
  return [lo, hi];
}
// Thickness of A behind the cut face under the screw head: material connected to the cut face inside the head
// cylinder, measured to its far end
function screwHeadDepth(A, pin, rHead, clamp) {
  const bb = A.boundingBox(), L = Math.hypot(bb.max[0] - bb.min[0], bb.max[1] - bb.min[1], bb.max[2] - bb.min[2]) + 2;
  const top = Math.max(0, pin.amax || 0) + 0.5;
  const probe = cylinderAlong(add(pin.p, mul(pin.axis, (top - L) / 2)), pin.axis, L + top, rHead, 32);
  const I = A.intersect(probe); probe.delete();
  const comps = I.decompose(); I.delete();
  let T = 0; const keep = [];
  for (const c of comps) { const [lo, hi] = extentAlong(c, pin.p, pin.axis); if (hi > Math.min(0, pin.amin || 0) - 1) { T = Math.max(T, -lo); keep.push(c); } else c.delete(); }
  // Where the bore first runs partly through air: at a slanted exit that is only the last stretch; much earlier
  // means the bore breaks out sideways (e.g. through a thin leg)
  let side = 0;
  if (keep.length && T > clamp + 2 * rHead + 2) {
    const U = W.Manifold.union(keep);
    for (let z = clamp; z < T - 2 * rHead - 2; z += 2) {
      const sl = cylinderAlong(add(pin.p, mul(pin.axis, -z - 1)), pin.axis, 2, rHead * 0.95, 24);
      const X = U.intersect(sl), f = X.volume() / sl.volume(); X.delete(); sl.delete();
      if (f < 0.97) { side = z; break; }
    }
    U.delete();
  }
  keep.forEach((c) => c.delete());
  return { T, side };
}
// Direction (angle around the axis, in the local u/v frame) of the shortest way from the nut pocket to the outside
// of B, or null if the pocket is enclosed within reach.
// Longest channel from the nut to the outside: the nut has to be pushed in by hand or with a small tool, and a
// deep channel cannot be reached
export const NUT_SLOT_MAX = 10;
function screwNutSlot(B, pin, D) {
  const b = basisFromW(pin.axis), c = add(pin.p, mul(pin.axis, D.n0 + D.nutT / 2)), Ls = D.nutF / 2 + NUT_SLOT_MAX + 1;
  const box = W.Manifold.cube([2 * Ls, 2 * Ls, 2 * Ls], true).translate(c);
  const Bc = B.intersect(box); box.delete();
  let best = null;
  for (let k = 0; k < 12; k++) {
    const ph = (k * Math.PI) / 6, dir = add(mul(b.u, Math.cos(ph)), mul(b.v, Math.sin(ph)));
    const s0 = W.Manifold.cube([Ls, D.nutF, D.nutT], false).translate([0, -D.nutF / 2, -D.nutT / 2]).rotate([0, 0, (k * 180) / 6]);
    const s = s0.transform(frameToWorld(b, c)); s0.delete();
    const I = Bc.intersect(s); s.delete();
    const comps = I.decompose(); I.delete();
    let exit = 0;
    for (const q of comps) { const [lo, hi] = extentAlong(q, c, dir); if (lo < D.rNut + 0.5) exit = Math.max(exit, hi); q.delete(); }
    if (exit < Ls - 0.5 && (!best || exit < best.exit)) best = { k, exit };
  }
  Bc.delete();
  return best;
}
// Plan per pin (also reused for the working mesh, so both get the same screw): head depth, clamp, screw length,
// nut slot or fallback to an insert
export function screwPlan(A, B, pin, o) {
  const D0 = screwDims(o);
  const { T, side } = screwHeadDepth(A, pin, D0.rHead, D0.clamp);
  const clamp = T >= D0.clamp + 1 || T <= 0 ? D0.clamp : Math.max(0.5, T);
  let kind = o.screw.kind, slot = null;
  if (kind === 'nut') { slot = screwNutSlot(B, pin, screwDims(o, clamp, 'nut')); if (!slot) kind = 'insert'; }
  const D = screwDims(o, clamp, kind);
  return { T, side, clamp, kind, slot, len: D.len, bore: T > clamp ? T - clamp : 0, fallback: kind !== o.screw.kind };
}
function screwShapes(pin, o, pl) {
  const D = screwDims(o, pl.clamp, pl.kind), b = basisFromW(pin.axis);
  const place = (m, z) => { const r = m.transform(frameToWorld(b, add(pin.p, mul(pin.axis, z)))); m.delete(); return r; };
  const cyl = (z0, z1, r, seg = 32) => place(W.Manifold.cylinder(z1 - z0, r, r, seg, false), z0);
  const zA = Math.max(0, pin.amax || 0) + 0.5, zB = Math.min(0, pin.amin || 0) - 0.5;
  const ha = [cyl(-pl.clamp - 0.3, zA, D.rClear)];
  if (pl.T > pl.clamp) ha.push(cyl(-pl.T - 1, -pl.clamp, D.rHead, 40));
  const hb = [cyl(zB, D.depthB, D.rClear)];
  if (pl.kind === 'insert') hb.push(cyl(zB, D.s.insL + 1, D.rIns, 40));
  else {
    const rot = (pl.slot ? pl.slot.k : 0) * 30;
    const hex = W.Manifold.cylinder(D.nutT, D.rNut, D.rNut, 6, false).rotate([0, 0, rot]);
    const sl = W.Manifold.cube([(pl.slot ? pl.slot.exit : 0) + 1.5, D.nutF, D.nutT], false).translate([0, -D.nutF / 2, 0]).rotate([0, 0, rot]);
    const u = hex.add(sl); hex.delete(); sl.delete();
    hb.push(place(u, D.n0));
  }
  const shaft = cyl(-pl.clamp, D.len - pl.clamp, D.d / 2 - 0.05, 24), head = cyl(-pl.clamp - D.s.headH, -pl.clamp, D.s.head / 2, 24);
  return { ha, hb, inserts: [{ m: shaft, both: true }, { m: head, both: true }] };
}

// Joints. Local axis system: z = pin.axis (from A to B), 0 = cut face.
// Ball joint: neck (0.55 R) and ball (R) on A, ball centre at distance o.length; the ball is cross-slotted and
// snaps into the socket in B, whose opening is slightly smaller than the ball. The channel widens towards the
// cut face (about 19°), so the joint can tilt and rotate.
// Pivot pin: pin with a collar at the tip, slotted lengthwise; B gets a hole with an undercut. Rotates freely.
function jointShapes(pin, o, emb) {
  const b = basisFromW(pin.axis);
  const place = (m, z) => { const r = m.transform(frameToWorld(b, add(pin.p, mul(pin.axis, z)))); m.delete(); return r; };
  const cyl = (z0, z1, r0, r1, seg = 40) => place(W.Manifold.cylinder(z1 - z0, r0, r1, seg, false), z0);
  const box = (sx, sy, z0, z1) => place(W.Manifold.cube([sx, sy, z1 - z0], true).translate([0, 0, (z1 - z0) / 2]), z0);
  const t = o.tol;
  if (o.mode === 'ball') {
    const R = o.radius, c = Math.max(o.length, R * 1.2), rn = 0.55 * R;
    const neck = cyl(-emb, c, rn, rn), ball = place(W.Manifold.sphere(R, 48), c);
    const p0 = neck.add(ball); neck.delete(); ball.delete();
    const ws = Math.max(0.6, 0.2 * R), z0 = c - 0.3 * R, z1 = c + R + 0.5;
    const s1 = box(ws, 2 * R + 2, z0, z1), s2 = box(2 * R + 2, ws, z0, z1);
    const sl = s1.add(s2); s1.delete(); s2.delete();
    const peg = p0.subtract(sl); p0.delete(); sl.delete();
    const cav = place(W.Manifold.sphere(R + t, 48), c);
    const ro = 0.8 * R, ch = cyl(-emb - t, c, ro + (c + emb + t) * 0.35, ro);
    const hole = cav.add(ch); cav.delete(); ch.delete();
    return { peg, hole, reach: c + R + t };
  }
  const r = o.radius, L = o.length, lip = Math.max(0.3, 0.12 * r), h = Math.max(1.2, 0.5 * r);
  const body = cyl(-emb, L - h, r, r), collar = cyl(L - h, L, r + lip, r * 0.8);
  const p0 = body.add(collar); body.delete(); collar.delete();
  const ws = 2 * lip + 0.4, sl = box(ws, 2 * (r + lip) + 2, L * 0.35, L + 0.5);
  const peg = p0.subtract(sl); p0.delete(); sl.delete();
  const h1 = cyl(-emb - t, L + t, r + t, r + t), h2 = cyl(L - h - t, L + t, r + lip + t, r + lip + t);
  const hole = h1.add(h2); h1.delete(); h2.delete();
  return { peg, hole, reach: L + t };
}
export function jointReach(o) { return o.mode === 'ball' ? Math.max(o.length, o.radius * 1.2) + o.radius + o.tol : o.length + o.tol; }

// Add connectors to two finished parts afterwards. A and B stay unchanged (for undo). pins: [{p, axis, amin,
// amax}], axis points from A to B. Result: new parts, dowels if any, collisions.
export function applyJoint(A, B, pins, o) {
  const a = A.translate([0, 0, 0]), b = B.translate([0, 0, 0]);
  return applyConnectors(a, b, pins, o);
}

// Checks for each connector whether the hole breaks out of the part and whether the minimum wall remains all
// around. Exact, via volumes. Result per connector: { out, wall, shapes: [Manifold of the break-outs] }
export function jointOutside(A, B, pins, o) {
  const rh = o.radius + o.tol, rh0 = rh;
  return pins.map((pin) => {
    const segs = [];
    // Do not check directly at the cut face (m): the two parts only nearly touch there, especially when one of
    // them is a simplified working mesh. A sideways break-out still shows up below it.
    const m = o.margin ?? 0.4;
    if (o.mode === 'screw') {
      // nut pocket or insert hole in B. The head side is not checked: the head bore opens to the outside by
      // design, and a part thinner than the clamp length simply gets a through hole with the head on its surface.
      const D = screwDims(o);
      if (D.kind === 'insert') segs.push([B, m, D.s.insL + 1, D.rIns], [B, D.s.insL + 1, D.depthB, D.rClear]);
      else segs.push([B, m, D.n0, D.rClear], [B, D.n0, D.n0 + D.nutT, D.rNut], [B, D.n0 + D.nutT, D.depthB, D.rClear]);
    } else if (o.mode === 'magnet') {
      const d = o.length + o.tol * 2;
      segs.push([A, Math.min(0, pin.amin || 0) - d, Math.min(0, pin.amin || 0) - m], [B, Math.max(0, pin.amax || 0) + m, Math.max(0, pin.amax || 0) + d]);
    } else if (o.mode === 'dowel') {
      const L = o.length / 2 + o.depthExtra;
      segs.push([A, -L, -m], [B, m, L]);
    } else if (o.mode === 'ball' || o.mode === 'swivel') segs.push([B, m, jointReach(o)]);
    else if (o.mode === 'square') segs.push([B, m, o.length / 2 + o.depthExtra, 0, true]);
    else segs.push([B, m, o.length / 2 + o.depthExtra]);
    let out = 0, wall = 0; const shapes = [];
    // Compute only the neighbourhood of the connector: trim A and B to a cube around it (much faster than the
    // whole shape with millions of triangles)
    let Ab = A, Bb = B, own = false;
    if (o.local !== false) {
      const R = (o.mode === 'square' ? Math.hypot(o.hx, o.hy) + o.tol : rh) + o.wall + 2 + Math.max(...segs.map(([, a0, a1]) => Math.max(Math.abs(a0), Math.abs(a1)))) + o.wall;
      const box = W.Manifold.cube([2 * R, 2 * R, 2 * R], true).translate(pin.p);
      Ab = A.intersect(box); Bb = B.intersect(box); box.delete(); own = true;
    }
    for (const [, a0, a1, rs, rect] of segs) {
      if (!(a1 > a0)) continue;
      const rh = rs || rh0;
      // rectangular pin: hole and wall zone have its shape (k: side wall slope)
      const k = rect ? rectSlope(o) : 0;
      const c = rect ? rectPrism(pin.p, pin.axis, pin.dir, a0, a1, o.hx + o.tol, o.hy + o.tol, k) : cylinderAlong(add(pin.p, mul(pin.axis, (a0 + a1) / 2)), pin.axis, a1 - a0, rh, 24);
      // anything in neither A nor B lies outside the model
      const x0 = c.subtract(Ab), x = x0.subtract(Bb); x0.delete(); const v = x.volume();
      // small leftovers at a curved cut face do not count
      if (v > 0.02 * c.volume() + 0.05) { out += v; shapes.push(x); } else x.delete();
      const w = rect ? rectPrism(pin.p, pin.axis, pin.dir, a0, a1 + o.wall, o.hx + o.tol + o.wall, o.hy + o.tol + o.wall, k)
        : cylinderAlong(add(pin.p, mul(pin.axis, (a0 + a1) / 2 + (a0 < 0 ? -o.wall / 2 : o.wall / 2))), pin.axis, a1 - a0 + o.wall, rh + o.wall, 24);
      const y0 = w.subtract(Ab), y = y0.subtract(Bb); y0.delete(); const vy = y.volume(); y.delete();
      const cut = w.volume() - c.volume();
      if (vy > 0.04 * cut + 0.1) wall += vy;
      c.delete(); w.delete();
    }
    if (own) { Ab.delete(); Bb.delete(); }
    return { out, wall, shapes };
  });
}

// ---- Connector size from the cut face ----
// rIn: radius of the largest circle that fits into the cut face (largest island if there are several). Dowels
// and pins are sized from it; magnets keep their real dimensions, ball joints and pivot pins stay as configured
// (their size depends on the desired movement, not on the face).
export function autoConnDims(o, rIn) {
  if (!o || !o.autoSize || !(o.mode === 'dowel' || o.mode === 'peg') || !(rIn > 0)) return o;
  const f = o.count > 1 ? 0.5 : 0.7;
  let dia = Math.round(f * rIn * 2) / 2;
  dia = Math.min(10, Math.max(3, dia));
  // hole including clearance and minimum wall must fit into the face
  const fit = Math.floor(2 * (rIn - o.tol - o.wall - 0.2) * 2) / 2;
  if (fit >= 2) dia = Math.min(dia, fit); else dia = Math.min(dia, 2);
  const len = o.mode === 'dowel' ? Math.min(30, Math.max(8, Math.round(2.5 * dia))) : Math.min(24, Math.max(6, Math.round(2 * dia)));
  return { ...o, radius: dia / 2, length: len, minSpacing: dia * 2, autoSize: false, autoFrom: +rIn.toFixed(2) };
}
// largest inscribed circle of a cross-section (bisection over inward offset)
// Detailed outlines (scanned or generated models) are simplified by 0.02 mm first: offsetting thousands of vertices
// fourteen times is slow, and the radius changes by far less than the bisection resolution.
export function sectionInRadius(cs) {
  const s = cs.numVert() > 400 ? cs.simplify(0.02) : cs;
  let lo = 0, hi = Math.sqrt(Math.max(s.area(), 1e-6));
  for (let i = 0; i < 14; i++) { const m = (lo + hi) / 2; const o = s.offset(-m, 'Round', 2, 12); const e = o.isEmpty(); o.delete(); if (e) hi = m; else lo = m; }
  if (s !== cs) s.delete();
  return lo;
}

// ---- Plane cut ----
// normal: vector, offset: distance of the plane from the origin along normal
export function cutPlane(body, normal, offset, conn) {
  normal = norm(normal);
  const [pos, neg] = body.splitByPlane(normal, offset); // pos: side towards +normal
  if (pos.isEmpty() || neg.isEmpty()) { pos.delete(); neg.delete(); throw new Error(tl('Die Ebene schneidet das Modell nicht.')); }
  let pins = [];
  if (conn && conn.pins && conn.pins.length) pins = conn.pins.map((q) => ({ p: sub(q, mul(normal, dot(q, normal) - offset)), axis: normal }));
  else if (conn && conn.count > 0) { pins = findPlanePins(body, normal, offset, conn); if (pins.co) conn = pins.co; }
  // A = negative side, B = positive side; axis points from A to B
  const res = applyConnectors(neg, pos, pins, conn || { mode: 'none' });
  return { parts: [res.A, res.B], dowel: res.dowel, pins, conn, requested: conn ? (conn.pins && conn.pins.length ? conn.pins.length : conn.count) : 0, clash: res.clashes };
}

// total length around a connector that must lie in material
function connSpan(o) {
  if (o.mode === 'magnet') return 2 * (o.length + 2 * o.tol);
  if (o.mode === 'peg' || o.mode === 'square') return o.length + o.depthExtra;
  if (o.mode === 'ball' || o.mode === 'swivel') return jointReach(o) + 1;
  return o.length + 2 * o.depthExtra;
}

// exclusion zone (axis-aligned box) around a connector including clearance and wall
function connZone(pin, o) {
  const h = connSpan(o) / 2 + o.wall + (pin.embed || 0), R = o.radius + o.tol + o.wall;
  const min = [], max = [];
  for (let k = 0; k < 3; k++) { const e = Math.abs(pin.axis[k]) * h + Math.sqrt(Math.max(0, 1 - pin.axis[k] * pin.axis[k])) * R; min.push(pin.p[k] - e); max.push(pin.p[k] + e); }
  return { min, max };
}

export function findPlanePins(body, normal, offset, o, seed = null) {
  normal = norm(normal);
  const b = basisFromW(normal);
  const origin = mul(normal, offset);
  const local = body.transform(worldToFrame(b, origin)); // plane = z=0
  let sec = local.slice(0);
  if (seed) { const c = pickComponent(sec, [dot(sub(seed, origin), b.u), dot(sub(seed, origin), b.v)]); sec.delete(); sec = c ? c.cs : W.CrossSection.ofPolygons([]); }
  let co = null;
  if (o.autoSize && !sec.isEmpty()) { co = o = autoConnDims(o, sectionInRadius(sec)); }
  const clearance = o.radius + o.tol + o.wall;
  const inner = sec.offset(-clearance, 'Round', 2, 24);
  const polys = inner.toPolygons();
  const bb = sec.bounds();
  sec.delete(); inner.delete();
  if (!polys.length) { local.delete(); const e = []; if (co) e.co = co; return e; }
  const half = connSpan(o) / 2;
  // Local region around the plane - makes the tests much faster
  const slab0 = local.trimByPlane([0, 0, 1], -(half + o.wall + 1));
  const slab = slab0.trimByPlane([0, 0, -1], -(half + o.wall + 1));
  slab0.delete(); local.delete();
  const sx = bb.max[0] - bb.min[0], sy = bb.max[1] - bb.min[1];
  const step = Math.max(Math.max(sx, sy) / 14, o.radius);
  const cands = [];
  for (let x = bb.min[0] + step / 2; x < bb.max[0]; x += step)
    for (let y = bb.min[1] + step / 2; y < bb.max[1]; y += step) {
      if (!pointInPolys([x, y], polys)) continue;
      if (o.avoid && o.avoid.length) {
        const w = add(add(mul(b.u, x), mul(b.v, y)), origin), R = o.radius + o.tol + o.wall, h = connSpan(o) / 2 + o.wall;
        const zmin = [], zmax = []; for (let k = 0; k < 3; k++) { const e = Math.abs(normal[k]) * h + Math.sqrt(Math.max(0, 1 - normal[k] * normal[k])) * R; zmin.push(w[k] - e); zmax.push(w[k] + e); }
        if (o.avoid.some((z) => z.min.every((v, k) => v < zmax[k]) && z.max.every((v, k) => v > zmin[k]))) continue;
      }
      if (fullyInside(slab, [x, y, 0], [0, 0, 1], 2 * half + 2 * o.wall, o.radius + o.tol + o.wall))
        cands.push({ p: [x, y, 0] });
    }
  slab.delete();
  const picked = pickSpread(cands, o.count, o.minSpacing);
  const res = picked.map((c) => ({ p: add(add(add(mul(b.u, c.p[0]), mul(b.v, c.p[1])), origin), [0, 0, 0]), axis: normal }));
  if (co) res.co = co;
  return res;
}

// ---- Contour cut ----
// view: key from VIEWS or a free frame (see viewFrame), pts: [[u,v],...] in view coordinates (mm)
// closed: true = contour is a closed area (punch out), false = open line across the model
// gap: total gap width (mm), each part is set back by gap/2
// lim: optional depth range {lo, hi} along the view axis w (closed contours only, see contourSlab); without it the
// tool reaches through the whole model
export function cutContour(body, viewKey, pts, closed, gap, conn, lim = null) {
  const V = viewFrame(viewKey);
  const b = { u: V.u, v: V.v, w: V.w };
  const toF = worldToFrame(b), toW = frameToWorld(b);
  const local = body.transform(toF);
  const bb = bbox(local);
  const poly = toolPolygon(pts, closed, bb);
  const cs0 = W.CrossSection.ofPolygons([poly], 'NonZero');
  const slab = closed && lim ? lim : null;
  // Without a depth limit the tool reaches 10 mm past the model on both sides; with one it spans the slab, made
  // shorter (inner tool) or longer (outer tool) by half the gap so the gap also opens at the slab's ends
  const mk = (cs, grow) => {
    const z0 = slab ? slab.lo - grow : bb.min[2] - 10, z1 = slab ? slab.hi + grow : bb.max[2] + 10;
    const e = cs.extrude(Math.max(z1 - z0, 1e-3)); const t = e.translate([0, 0, z0]); e.delete(); return t;
  };
  const csIn = gap > 0 ? cs0.offset(-gap / 2, 'Round', 2, 32) : cs0;
  const csOut = gap > 0 ? cs0.offset(gap / 2, 'Round', 2, 32) : cs0;
  const toolIn = mk(csIn, -gap / 2), toolOut = mk(csOut, gap / 2);
  let A = local.intersect(toolIn);
  let B = local.subtract(toolOut);
  toolIn.delete(); toolOut.delete();
  if (A.isEmpty() || B.isEmpty()) {
    const noneInSlab = slab && A.isEmpty();
    A.delete(); B.delete(); local.delete(); cs0.delete();
    if (gap > 0) { csIn.delete(); csOut.delete(); }
    if (noneInSlab) throw new Error(tl('Im begrenzten Bereich liegt kein Material. Versatz verkleinern oder Tiefe vergrößern.'));
    throw new Error(tl('Die Kontur teilt das Modell nicht in zwei Teile. Die Linie muss komplett quer durch die Silhouette laufen (oder bei geschlossener Kontur einen Teil des Modells umschließen).'));
  }
  let pins = [];
  // connectors are only searched inside the slab
  const pinBox = slab ? { min: [bb.min[0], bb.min[1], slab.lo], max: [bb.max[0], bb.max[1], slab.hi], size: [bb.size[0], bb.size[1], slab.hi - slab.lo] } : bb;
  if (conn && conn.count > 0) pins = findContourPins(local, poly, closed, pinBox, conn, gap);
  const res = applyConnectors(A, B, pins, conn || { mode: 'none' });
  const pa = res.A.transform(toW), pb = res.B.transform(toW);
  res.A.delete(); res.B.delete(); local.delete(); cs0.delete();
  if (gap > 0) { csIn.delete(); csOut.delete(); }
  const pinsW = pins.map((p) => ({ p: toWorldPt(b, p.p), axis: toWorldDir(b, p.axis) }));
  return { parts: [pa, pb], dowel: res.dowel, pins: pinsW, requested: conn ? conn.count : 0, clash: res.clashes };
}
// Frontmost point of the model inside a closed contour, along the view axis (the viewer looks along -w, so the
// front is the largest w). pos: world vertex positions (x,y,z per vertex). Vertices are dense on the models this
// is used for; null if no vertex lies inside the contour.
export function contourFront(pos, viewKey, pts) {
  const V = viewFrame(viewKey); if (!V || !pts || pts.length < 3) return null;
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const p of pts) { u0 = Math.min(u0, p[0]); u1 = Math.max(u1, p[0]); v0 = Math.min(v0, p[1]); v1 = Math.max(v1, p[1]); }
  const [ux, uy, uz] = V.u, [vx, vy, vz] = V.v, [wx, wy, wz] = V.w, n = pts.length;
  let best = -Infinity;
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i], y = pos[i + 1], z = pos[i + 2];
    const u = x * ux + y * uy + z * uz; if (u < u0 || u > u1) continue;
    const v = x * vx + y * vy + z * vz; if (v < v0 || v > v1) continue;
    const w = x * wx + y * wy + z * wz; if (w <= best) continue;
    let inside = false;
    for (let a = 0, c = n - 1; a < n; c = a++) {
      const pa = pts[a], pc = pts[c];
      if ((pa[1] > v) !== (pc[1] > v) && u < ((pc[0] - pa[0]) * (v - pa[1])) / (pc[1] - pa[1]) + pa[0]) inside = !inside;
    }
    if (inside) best = w;
  }
  return best === -Infinity ? null : best;
}
// Depth range of a closed contour: from `offset` mm behind the frontmost point inside the contour, `depth` mm deep
export function contourSlab(front, offset, depth) {
  if (front == null || !(depth > 0)) return null;
  const hi = front - Math.max(0, offset || 0);
  return { lo: hi - depth, hi, front };
}
const toWorldPt = (b, p) => add(add(mul(b.u, p[0]), mul(b.v, p[1])), mul(b.w, p[2]));
const toWorldDir = toWorldPt;

// Polygon of the cutting tool. Open line: extend the ends far and close over one side.
export function toolPolygon(pts, closed, bb) {
  if (closed) return pts.map((p) => [p[0], p[1]]);
  const D = Math.max(bb.size[0], bb.size[1]) * 4 + 100;
  const p0 = pts[0], p1 = pts[1], pn = pts[pts.length - 1], pm = pts[pts.length - 2];
  const d0 = norm([p0[0] - p1[0], p0[1] - p1[1], 0]);
  const dn = norm([pn[0] - pm[0], pn[1] - pm[1], 0]);
  const s = [p0[0] + d0[0] * D, p0[1] + d0[1] * D];
  const e = [pn[0] + dn[0] * D, pn[1] + dn[1] * D];
  // overall direction, close on its left side
  const g = norm([e[0] - s[0], e[1] - s[1], 0]);
  const left = [-g[1], g[0]];
  const e2 = [e[0] + left[0] * D, e[1] + left[1] * D];
  const s2 = [s[0] + left[0] * D, s[1] + left[1] * D];
  return [s, ...pts.map((p) => [p[0], p[1]]), e, e2, s2];
}

function findContourPins(local, poly, closed, bb, o, gap) {
  // Candidates along the line (only the segments set by the user)
  const segs = [];
  const n = poly.length;
  // Open contour: segments 1..pts (index 0 = extended start). All are taken; the tests filter out the outside.
  for (let i = 0; i < n; i++) {
    if (!closed && i >= n - 3) break; // skip closing segments
    const a = poly[i], c = poly[(i + 1) % n];
    segs.push([a, c]);
  }
  // Orientation: normals point out of the tool (A) towards B
  let area = 0; for (let i = 0; i < n; i++) { const a = poly[i], c = poly[(i + 1) % n]; area += a[0] * c[1] - c[0] * a[1]; }
  const ccw = area > 0;
  const step = Math.max(o.radius * 2, Math.max(bb.size[0], bb.size[1]) / 25);
  const zs = [];
  const zn = Math.max(3, Math.min(9, Math.round(bb.size[2] / (o.radius * 4))));
  for (let k = 1; k < zn; k++) zs.push(bb.min[2] + (bb.size[2] * k) / zn);
  const cands = [];
  const tests = [];
  for (const [a, c] of segs) {
    const dx = c[0] - a[0], dy = c[1] - a[1], L = Math.hypot(dx, dy);
    if (L < 1e-6) continue;
    const t = [dx / L, dy / L];
    const nrm = ccw ? [t[1], -t[0], 0] : [-t[1], t[0], 0];
    const cnt = Math.floor(L / step);
    for (let s = 0; s <= cnt; s++) {
      const q = (s + 0.5) * (L / (cnt + 1));
      const px = a[0] + t[0] * q, py = a[1] + t[1] * q;
      if (px < bb.min[0] || px > bb.max[0] || py < bb.min[1] || py > bb.max[1]) continue;
      // Distance to segment ends (corners) - no pins there
      if (q < o.radius + o.wall || L - q < o.radius + o.wall) continue;
      for (const z of zs) tests.push({ p: [px, py, z], axis: nrm });
    }
  }
  // Limit the count so it stays responsive
  const maxTests = 160;
  const stride = Math.max(1, Math.ceil(tests.length / maxTests));
  const len = connSpan(o) + 2 * o.wall + gap;
  for (let i = 0; i < tests.length; i += stride) {
    const tc = tests[i];
    if (fullyInside(local, tc.p, tc.axis, len, o.radius + o.tol + o.wall)) cands.push(tc);
  }
  return pickSpread(cands, o.count, o.minSpacing);
}

// Create a dovetail/puzzle profile from a straight line
// a,b: end points [u,v]; teeth: number of teeth; depth: tooth depth; flare: widening (0..0.45)
export function dovetailProfile(a, b, teeth, depth, flare = 0.25) {
  const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy);
  const t = [dx / L, dy / L], nl = [-t[1], t[0]];
  const P = (s, h) => [a[0] + t[0] * s + nl[0] * h, a[1] + t[1] * s + nl[1] * h];
  const pts = [P(0, 0)];
  const pitch = L / (2 * teeth + 1); // border, teeth and gaps equally wide
  let s = pitch;
  for (let i = 0; i < teeth; i++) {
    const w = pitch;
    pts.push(P(s, 0));
    pts.push(P(s - w * flare, depth));
    pts.push(P(s + w + w * flare, depth));
    pts.push(P(s + w, 0));
    s += 2 * w;
  }
  pts.push(P(L, 0));
  return pts;
}

// Puzzle profile from a straight line: round knobs (diameter D) on a narrower neck, as on jigsaw pieces. The knob
// is wider than its neck, so the parts lock against pulling apart. depth = neck length + D.
export function puzzleProfile(a, b, knobs, depth, seg = 24) {
  const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy);
  const t = [dx / L, dy / L], nl = [-t[1], t[0]];
  const P = (s, h) => [a[0] + t[0] * s + nl[0] * h, a[1] + t[1] * s + nl[1] * h];
  const pitch = L / knobs;
  // Knob no wider than the spacing allows (keep a land between knobs and at the ends)
  const R = Math.min(depth / 2.6, pitch * 0.32), hw = 0.6 * R, hc = depth - R;
  const y0 = Math.sqrt(R * R - hw * hw);
  const th0 = Math.atan2(-y0, -hw) + 2 * Math.PI, th1 = Math.atan2(-y0, hw); // lower left to lower right, over the top
  const pts = [P(0, 0)];
  for (let i = 0; i < knobs; i++) {
    const s = (i + 0.5) * pitch;
    pts.push(P(s - hw, 0), P(s - hw, hc - y0));
    for (let k = 1; k < seg; k++) { const th = th0 - ((th0 - th1) * k) / seg; pts.push(P(s + R * Math.cos(th), hc + R * Math.sin(th))); }
    pts.push(P(s + hw, hc - y0), P(s + hw, 0));
  }
  pts.push(P(L, 0));
  return pts;
}

export function projectOutline(body, viewKey) {
  const V = viewFrame(viewKey);
  const local = body.transform(worldToFrame({ u: V.u, v: V.v, w: V.w }));
  const cs = local.project();
  const polys = cs.toPolygons();
  const bb = bbox(local);
  cs.delete(); local.delete();
  return { polys, bb };
}

// Preview of the cutting tool (clipped to the model region), in world coordinates. lim: depth range as in cutContour
export function contourToolPreview(body, viewKey, pts, closed, lim = null) {
  const V = viewFrame(viewKey);
  const b = { u: V.u, v: V.v, w: V.w };
  const local = body.transform(worldToFrame(b));
  const bb = bbox(local); local.delete();
  const poly = toolPolygon(pts, closed, bb);
  const cs = W.CrossSection.ofPolygons([poly], 'NonZero');
  const slab = closed && lim ? lim : null;
  const z0 = slab ? slab.lo : bb.min[2] - 2, z1 = slab ? slab.hi : bb.max[2] + 2;
  const e = cs.extrude(Math.max(z1 - z0, 1e-3)); cs.delete();
  const t = e.translate([0, 0, z0]); e.delete();
  const m = 6;
  const box = W.Manifold.cube([bb.size[0] + 2 * m, bb.size[1] + 2 * m, bb.size[2] + 8], false).translate([bb.min[0] - m, bb.min[1] - m, bb.min[2] - 4]);
  const clip = slab ? t : t.intersect(box); if (!slab) t.delete(); box.delete();
  const r = clip.transform(frameToWorld(b)); clip.delete();
  return r;
}

// Split with planes automatically until each part fits the build volume
// bv: [x,y,z] build volume in mm, margin: safety margin
export function autoSplit(body, bv, conn, margin = 5, maxParts = 64) {
  const lim = bv.map((v) => Math.max(10, v - margin));
  const out = [];
  let dowels = 0, cuts = 0, missing = 0, clash = 0, shifted = 0, blocked = 0;
  const zones = []; // exclusion zones around placed connectors (axis-aligned boxes)
  const sizes = new Map(); // dowel sizes (differ per cut with automatic size)
  const queue = [body];
  while (queue.length) {
    const m = queue.shift();
    const b = bbox(m);
    let ax = -1, worst = 1;
    for (let i = 0; i < 3; i++) { const r = b.size[i] / lim[i]; if (r > worst + 1e-6) { worst = r; ax = i; } }
    if (ax < 0 || out.length + queue.length + 1 >= maxParts) { out.push(m); continue; }
    const n = Math.ceil(b.size[ax] / lim[ax]);
    const normal = [0, 0, 0]; normal[ax] = 1;
    // Cut at 1/n so parts come out evenly sized. If a connector of an earlier cut lies there, the plane is
    // shifted (within the range where both sides still fit the build volume); otherwise a pin would be cut off
    // or a hole split.
    const pref = b.min[ax] + b.size[ax] / n;
    const near = zones.filter((z) => z.max.every((v, k) => v >= b.min[k]) && z.min.every((v, k) => v <= b.max[k]));
    const lo = Math.max(b.min[ax] + 1, b.max[ax] - lim[ax] * (n - 1)), hi = Math.min(b.max[ax] - 1, b.min[ax] + lim[ax]);
    let off = pref, moved = false;
    if (near.some((z) => z.min[ax] < off && off < z.max[ax])) {
      let best = null;
      for (const z of near) for (const c of [z.min[ax] - 0.5, z.max[ax] + 0.5]) {
        if (c < lo || c > hi || near.some((y) => y.min[ax] < c && c < y.max[ax])) continue;
        if (best === null || Math.abs(c - pref) < Math.abs(best - pref)) best = c;
      }
      if (best !== null) { off = best; moved = true; } else blocked++;
    }
    const co = conn && conn.count > 0 ? { ...conn, avoid: near } : conn;
    let res;
    try { res = cutPlane(m, normal, off, co); }
    catch (e) { off = b.min[ax] + b.size[ax] / 2; res = cutPlane(m, normal, off, co); }
    if (moved) shifted++;
    const used = res.conn || conn;
    for (const pin of res.pins || []) zones.push(connZone(pin, used));
    cuts++; clash += res.clash || 0;
    // Take the sample dowel from the cut (a plain round cylinder would not fit the keyed holes)
    if (res.dowel && res.pins.length) { dowels += res.pins.length; const k = used.radius + '|' + used.length; const e = sizes.get(k); if (e) { e.count += res.pins.length; res.dowel.delete(); } else sizes.set(k, { radius: used.radius, length: used.length, count: res.pins.length, m: res.dowel }); }
    else if (res.dowel) res.dowel.delete();
    if (conn && conn.count > 0) missing += Math.max(0, conn.count - res.pins.length);
    // Release the intermediate part (otherwise it stays in memory)
    if (m !== body && !res.parts.includes(m)) m.delete();
    for (const p of res.parts) {
      // A cut can split a part into several loose pieces
      const pieces = p.decompose();
      if (pieces.length > 1) { p.delete(); for (const x of pieces) { if (x.volume() > 1) queue.push(x); else x.delete(); } } else { pieces.forEach((x) => x.delete()); queue.push(p); }
    }
  }
  const dowelList = [...sizes.values()].sort((a, b) => b.radius - a.radius);
  return { parts: out, dowel: null, dowelList, dowelCount: dowels, cuts, missing, clash, shifted, blocked };
}

// STEP result from occt-import-js -> triangle soup
export function occtResultToTriangles(result) {
  if (!result || !result.success) throw new Error(tl('STEP-Datei konnte nicht gelesen werden.'));
  const chunks = [];
  for (const m of result.meshes) {
    const p = m.attributes.position.array, idx = m.index.array;
    const out = new Float32Array(idx.length * 3);
    for (let i = 0; i < idx.length; i++) { out[i * 3] = p[idx[i] * 3]; out[i * 3 + 1] = p[idx[i] * 3 + 1]; out[i * 3 + 2] = p[idx[i] * 3 + 2]; }
    chunks.push(out);
  }
  const n = chunks.reduce((s, c) => s + c.length, 0);
  const soup = new Float32Array(n); let o = 0; for (const c of chunks) { soup.set(c, o); o += c.length; }
  return soup;
}

// =====================================================================
// Cut selection on the model
// =====================================================================
// Splits a cross-section into connected regions and returns the one containing point q (u,v)
function pickComponent(cs, q) {
  const comps = cs.decompose();
  let best = null;
  for (const c of comps) {
    const polys = c.toPolygons();
    if (!best && pointInPolys(q, polys)) best = { cs: c, polys, area: c.area() };
    else c.delete();
  }
  return best;
}

// Cross-section of a plane (normal n, through point p), region containing the point seed
export function sectionAt(body, n, p, seed = p) {
  n = norm(n);
  const b = basisFromW(n);
  const offset = dot(n, p);
  const origin = mul(n, offset);
  const local = body.transform(worldToFrame(b, origin));
  const sec = local.slice(0);
  local.delete();
  const q = [dot(sub(seed, origin), b.u), dot(sub(seed, origin), b.v)];
  const c = pickComponent(sec, q);
  sec.delete();
  if (!c) return null;
  return { ...c, normal: n, offset, basis: b, origin };
}

function fibDirs(n) {
  // Evenly distributed directions on the hemisphere (plane normals, sign irrelevant)
  const out = [];
  const ga = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const z = 1 - i / (n - 1); // 1..0
    const r = Math.sqrt(Math.max(0, 1 - z * z));
    out.push([Math.cos(i * ga) * r, Math.sin(i * ga) * r, z]);
  }
  return out;
}
const angleBetween = (a, b) => Math.acos(Math.min(1, Math.abs(dot(norm(a), norm(b))))) * 180 / Math.PI;

// Finds the narrowest spot around the centre M (inside, below the clicked point). Returns a sorted list {normal,
// point, area}
export function findNecks(body, M, radius, opts = {}) {
  // Look only at the neighbourhood: keeps the search fast on large models
  const h = radius * 2.5;
  const box = W.Manifold.cube([2 * h, 2 * h, 2 * h], true).translate(M);
  const crop = body.intersect(box); box.delete();
  const steps = opts.steps || 7;
  const evalDir = (d) => {
    // Sample the area along the direction; only a true interior minimum counts as a neck, otherwise (e.g.
    // sphere, cap at the edge) the plane through the centre.
    // Rotate into the frame of the direction once, then slice all heights.
    const vals = [];
    d = norm(d);
    const b = basisFromW(d);
    const local = crop.transform(worldToFrame(b));
    for (let k = 0; k < steps; k++) {
      const t = -radius + (2 * radius * k) / (steps - 1);
      const p = add(M, mul(d, t));
      const sec = local.slice(dot(d, p));
      const c = pickComponent(sec, [dot(p, b.u), dot(p, b.v)]);
      sec.delete();
      if (c) c.cs.delete();
      vals.push(c ? { normal: d, point: p, area: c.area } : null);
    }
    local.delete();
    const mid = vals[(steps - 1) / 2];
    let best = null;
    for (let k = 1; k < steps - 1; k++) {
      const v = vals[k];
      if (!v || !vals[k - 1] || !vals[k + 1]) continue;
      if (v.area <= vals[k - 1].area && v.area <= vals[k + 1].area && (!best || v.area < best.area)) best = v;
    }
    return best || mid;
  };
  const res = [];
  for (const d of fibDirs(opts.dirs || 48)) { const r = evalDir(d); if (r) res.push(r); }
  res.sort((x, y) => x.area - y.area);
  // Refine around the best directions
  const refined = [];
  for (const r of res.slice(0, 3)) {
    let best = r;
    const bs = basisFromW(r.normal);
    for (const ang of [6, 12]) for (let i = 0; i < 8; i++) {
      const phi = (i / 8) * 2 * Math.PI, th = (ang * Math.PI) / 180;
      const d = norm(add(mul(bs.w, Math.cos(th)), add(mul(bs.u, Math.sin(th) * Math.cos(phi)), mul(bs.v, Math.sin(th) * Math.sin(phi)))));
      const e = evalDir(d);
      if (e && e.area < best.area) best = e;
    }
    refined.push(best);
  }
  crop.delete();
  return [...refined, ...res.slice(3)].sort((x, y) => x.area - y.area);
}

// Cut that separates only the branch the chosen cross-section belongs to. Returns {branch, rest, local,
// branchSide(+1/-1), section}
export function localPlaneSplit(body, n, p, seed = p) {
  n = norm(n);
  const sec = sectionAt(body, n, p, seed);
  if (!sec) throw new Error(tl('An dieser Stelle schneidet die Ebene das Modell nicht.'));
  const { offset, basis: b, origin } = sec;
  const q = [dot(sub(seed, origin), b.u), dot(sub(seed, origin), b.v)];
  const [pos, neg] = body.splitByPlane(n, offset);
  const posC = pos.decompose(), negC = neg.decompose();
  pos.delete(); neg.delete();
  const eps = 0.02;
  // Which pieces touch the chosen region, and do they touch other cut regions too?
  const info = (comps, side) => comps.map((m) => {
    const local = m.transform(worldToFrame(b, origin));
    const s = local.slice(side * eps);
    local.delete();
    const total = s.area();
    const c = pickComponent(s, q);
    s.delete();
    const touch = c ? c.area : 0;
    if (c) c.cs.delete();
    return { m, touch, onlyThis: c && total <= touch * 1.03 + 0.5, vol: m.volume() };
  });
  const pi = info(posC, 1), ni = info(negC, -1);
  const pT = pi.find((x) => x.touch > 0), nT = ni.find((x) => x.touch > 0);
  let branchSide = 0;
  if (pT && nT) {
    if (pT.onlyThis && nT.onlyThis) branchSide = pT.vol <= nT.vol ? 1 : -1;
    else if (pT.onlyThis) branchSide = 1;
    else if (nT.onlyThis) branchSide = -1;
  }
  const all = [...pi, ...ni];
  let branch, rest, local = branchSide !== 0;
  if (local) {
    const bInfo = branchSide > 0 ? pT : nT;
    branch = bInfo.m;
    const others = all.filter((x) => x !== bInfo).map((x) => x.m);
    rest = others.length === 1 ? others[0] : W.Manifold.union(others);
    if (others.length > 1) others.forEach((x) => x.delete());
  } else {
    // No clean branch: cut straight through
    branchSide = 1;
    const P = posC.length === 1 ? posC[0] : W.Manifold.union(posC);
    const N = negC.length === 1 ? negC[0] : W.Manifold.union(negC);
    if (posC.length > 1) posC.forEach((x) => x.delete());
    if (negC.length > 1) negC.forEach((x) => x.delete());
    branch = P; rest = N;
  }
  return { branch, rest, local, branchSide, section: sec };
}

// Contour lines and a thin slice of the cut face in world coordinates (for the preview)
export function sectionGeometry(sec) {
  const { basis: b, origin } = sec;
  const loops = sec.polys.map((poly) => poly.map(([u, v]) => add(add(mul(b.u, u), mul(b.v, v)), origin)));
  const disk0 = sec.cs.extrude(0.6, 0, 0, 1, true);
  const disk = disk0.transform(frameToWorld(b, origin));
  disk0.delete();
  return { loops, disk };
}

// Metrics of a cross-section: area, largest/smallest extent, centre
export function sectionStats(sec) {
  let cu = 0, cv = 0, n = 0, minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (const poly of sec.polys) for (const [u, v] of poly) { cu += u; cv += v; n++; minU = Math.min(minU, u); maxU = Math.max(maxU, u); minV = Math.min(minV, v); maxV = Math.max(maxV, v); }
  const c = [cu / n, cv / n];
  const center = add(add(mul(sec.basis.u, c[0]), mul(sec.basis.v, c[1])), sec.origin);
  return { area: sec.area, width: Math.max(maxU - minU, maxV - minV), depth: Math.min(maxU - minU, maxV - minV), center };
}

// Cut suggestions for a clicked point
// hit: surface point, M: interior point (midway between entry and exit of a ray)
export function suggestCuts(body, hit, M, opts = {}) {
  const bb = bbox(body);
  const diag = Math.hypot(...bb.size);
  const radius = opts.radius || Math.max(5, Math.min(diag * 0.12, Math.hypot(...sub(hit, M)) * 2.5));
  const necks = findNecks(body, M, radius, opts);
  const cands = [];
  // 1-2 necks with clearly different directions
  for (const nk of necks) {
    if (cands.length >= 2) break;
    if (cands.some((c) => angleBetween(c.normal, nk.normal) < 30)) continue;
    if (cands.length && nk.area > necks[0].area * 1.6) break;
    cands.push({ kind: 'neck', label: cands.length ? tl('Engstelle 2') : tl('Engstelle'), normal: nk.normal, point: nk.point });
  }
  const axes = [
    { kind: 'z', label: tl('Waagerecht'), normal: [0, 0, 1] },
    { kind: 'x', label: tl('Senkrecht (X)'), normal: [1, 0, 0] },
    { kind: 'y', label: tl('Senkrecht (Y)'), normal: [0, 1, 0] },
  ];
  for (const a of axes) {
    if (cands.some((c) => angleBetween(c.normal, a.normal) < 8)) continue;
    cands.push({ ...a, point: M });
  }
  const out = [];
  for (const c of cands) {
    const k = makeCandidate(body, c);
    if (!k) continue;
    // Drop duplicate suggestions (same area, same separated piece)
    const dup = out.find((o) => Math.abs(o.stats.area - k.stats.area) < 0.03 * k.stats.area && Math.abs(o.branchVol - k.branchVol) < 0.03 * k.branchVol);
    if (dup) { freeSuggestion(k); continue; }
    out.push(k);
  }
  return { cands: out, radius };
}

// Compute one suggestion (also used for fine adjustment: different normal/point)
export function makeCandidate(body, c) {
  try {
    const split = localPlaneSplit(body, c.normal, c.point, c.seed || c.point);
    const st = sectionStats(split.section);
    const bv = split.branch.volume(), rv = split.rest.volume();
    if (bv < 1 || rv < 1) { split.branch.delete(); split.rest.delete(); split.section.cs.delete(); return null; }
    return { ...c, normal: norm(c.normal), split, stats: st, branchVol: bv, restVol: rv };
  } catch (e) { return null; }
}

// Remove tiny slivers (almost no volume) from a part
export function dropSlivers(M) {
  const pcs = M.decompose(); if (pcs.length < 2) { pcs.forEach((x) => x.delete()); return M; }
  const tot = M.volume(); const keep = pcs.filter((x) => x.volume() > Math.max(1e-3, tot * 1e-4));
  if (!keep.length || keep.length === pcs.length) { pcs.forEach((x) => x.delete()); return M; }
  if (keep.length === 1) { pcs.forEach((x) => x !== keep[0] && x.delete()); M.delete(); return keep[0]; }
  const R2 = W.Manifold.compose(keep); pcs.forEach((x) => x.delete()); M.delete(); return R2;
}

// Execute the chosen suggestion with connectors
export function applySuggestion(body, cand, conn) {
  const { split } = cand;
  const n = mul(cand.normal, split.branchSide);
  let pins = [];
  if (conn && conn.count > 0) { const fp = findPlanePins(body, cand.normal, split.section.offset, conn, cand.seed || cand.point); if (fp.co) conn = fp.co; pins = fp.map((p) => ({ p: p.p, axis: n })); }
  // A = rest, B = separated piece, axis points from A to B
  const res = applyConnectors(dropSlivers(split.rest.asOriginal()), dropSlivers(split.branch.asOriginal()), pins, conn || { mode: 'none' });
  return { parts: [res.A, res.B], dowel: res.dowel, pins, conn, requested: conn ? conn.count : 0, local: split.local, clash: res.clashes };
}

export function freeSuggestion(c) {
  try { c.split.branch.delete(); c.split.rest.delete(); c.split.section.cs.delete(); } catch {}
}

// For region.js
export function initCoreRef(w) { W = w; }
export const fullyInsideExt = (...a) => fullyInside(...a);
export const applyConnectorsExt = (...a) => applyConnectors(...a);
export const pickSpreadExt = (...a) => pickSpread(...a);

// ---------- Multi-body files ----------
// Splits a triangle list into separate bodies. Bodies that touch only at edges or faces (e.g. part segmentations
// where neighbouring parts share the cut face) are separated cleanly at edges used more than twice: the faces
// around such an edge are paired so that each pair encloses a piece of interior.
// Returns a list of triangle lists (Float32Array, 9 values per triangle), largest body first. Very small slivers
// are assigned to the nearest large body.
export function splitBodies(positions, opt = {}) {
  const weldTol = opt.weldTol || 1e-4, minShare = opt.minShare ?? 0.002;
  const nTri = Math.floor(positions.length / 9), nC = nTri * 3;
  // Weld vertices
  let cap = 1; while (cap < nC * 2) cap <<= 1;
  const mask = cap - 1, table = new Int32Array(cap).fill(-1);
  const qx = new Int32Array(nC), qy = new Int32Array(nC), qz = new Int32Array(nC), P = new Float64Array(nC * 3);
  const vid = new Int32Array(nC); let nV = 0; const q = 1 / weldTol;
  for (let c = 0; c < nC; c++) {
    const x = positions[c * 3], y = positions[c * 3 + 1], z = positions[c * 3 + 2];
    const ix = Math.round(x * q) | 0, iy = Math.round(y * q) | 0, iz = Math.round(z * q) | 0;
    let h = (Math.imul(ix, 73856093) ^ Math.imul(iy, 19349663) ^ Math.imul(iz, 83492791)) & mask, f = -1;
    for (;;) { const v = table[h]; if (v < 0) break; if (qx[v] === ix && qy[v] === iy && qz[v] === iz) { f = v; break; } h = (h + 1) & mask; }
    if (f < 0) { f = nV++; table[h] = f; qx[f] = ix; qy[f] = iy; qz[f] = iz; P[f * 3] = x; P[f * 3 + 1] = y; P[f * 3 + 2] = z; }
    vid[c] = f;
  }
  const bad = new Uint8Array(nTri);
  for (let t = 0; t < nTri; t++) { const a = vid[t * 3], b = vid[t * 3 + 1], c = vid[t * 3 + 2]; if (a === b || b === c || a === c) bad[t] = 1; }
  // Sort edges by their smaller vertex (counting sort)
  const cnt = new Int32Array(nV + 1);
  for (let t = 0; t < nTri; t++) if (!bad[t]) for (let e = 0; e < 3; e++) { const a = vid[t * 3 + e], b = vid[t * 3 + (e + 1) % 3]; cnt[Math.min(a, b) + 1]++; }
  for (let v = 0; v < nV; v++) cnt[v + 1] += cnt[v];
  const fill = cnt.slice(0, nV), heO = new Int32Array(cnt[nV]), heT = new Int32Array(cnt[nV]), heS = new Int8Array(cnt[nV]);
  for (let t = 0; t < nTri; t++) if (!bad[t]) for (let e = 0; e < 3; e++) {
    const a = vid[t * 3 + e], b = vid[t * 3 + (e + 1) % 3], lo = Math.min(a, b), k = fill[lo]++;
    heO[k] = Math.max(a, b); heT[k] = t; heS[k] = a < b ? 1 : -1;
  }
  const par = new Int32Array(nTri); for (let t = 0; t < nTri; t++) par[t] = t;
  const find = (x) => { while (par[x] !== x) { par[x] = par[par[x]]; x = par[x]; } return x; };
  const unite = (a, b) => { a = find(a); b = find(b); if (a !== b) par[b] = a; };
  let nonManifold = 0;
  const grp = [], pend = [];
  for (let lo = 0; lo < nV; lo++) {
    const s = cnt[lo], e = cnt[lo + 1];
    for (let i = s; i < e; i++) {
      const hi = heO[i]; if (hi < 0) continue;
      grp.length = 0; grp.push(i);
      for (let j = i + 1; j < e; j++) if (heO[j] === hi) { grp.push(j); heO[j] = -1; }
      if (grp.length === 2) { if (heS[grp[0]] !== heS[grp[1]]) unite(heT[grp[0]], heT[grp[1]]); continue; }
      if (grp.length > 2) { nonManifold++; pend.push([lo, hi, grp.slice()]); }
    }
  }
  // Edges used more than twice: connect faces in (opposing) pairs, choosing the ones that are closest together
  // in the file. Programs write one body at a time, so each cap ends up with its part. (Pairing by angle around
  // the edge fails on slightly overlapping seams in some generated files.)
  for (const [, , g] of pend) {
    const plus = g.filter((k) => heS[k] > 0).map((k) => heT[k]), minus = g.filter((k) => heS[k] < 0).map((k) => heT[k]);
    const cand = [];
    for (const p of plus) for (const m of minus) cand.push([Math.abs(p - m), p, m]);
    cand.sort((x, y) => x[0] - y[0]);
    const used = new Set();
    for (const [, p, m] of cand) { if (used.has(p) || used.has(m)) continue; used.add(p); used.add(m); unite(p, m); }
  }
  // Collect bodies
  const root = new Int32Array(nTri), id = new Map(), sizes = [];
  for (let t = 0; t < nTri; t++) { if (bad[t]) { root[t] = -1; continue; } const r = find(t); let k = id.get(r); if (k === undefined) { k = sizes.length; id.set(r, k); sizes.push(0); } root[t] = k; sizes[k]++; }
  const nb = sizes.length, total = nTri - bad.reduce((s, x) => s + x, 0);
  const bb = Array.from({ length: nb }, () => [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
  for (let t = 0; t < nTri; t++) { const k = root[t]; if (k < 0) continue; const B = bb[k]; for (let c = 0; c < 3; c++) { const v = vid[t * 3 + c]; for (let j = 0; j < 3; j++) { const x = P[v * 3 + j]; if (x < B[j]) B[j] = x; if (x > B[j + 3]) B[j + 3] = x; } } }
  const minTri = Math.max(64, total * minShare);
  const big = []; for (let k = 0; k < nb; k++) if (sizes[k] >= minTri) big.push(k);
  if (!big.length) big.push(sizes.indexOf(Math.max(...sizes)));
  const target = new Int32Array(nb).fill(-1); big.forEach((k) => (target[k] = k));
  for (let k = 0; k < nb; k++) {
    if (target[k] >= 0) continue;
    const B = bb[k], c = [(B[0] + B[3]) / 2, (B[1] + B[4]) / 2, (B[2] + B[5]) / 2];
    let best = big[0], bd = Infinity;
    for (const g of big) { const G = bb[g]; let d = 0; for (let j = 0; j < 3; j++) { const o = Math.max(G[j] - c[j], 0, c[j] - G[j + 3]); d += o * o; } if (d < bd) { bd = d; best = g; } }
    target[k] = best;
  }
  const out = new Map(); for (const g of big) out.set(g, 0);
  for (let t = 0; t < nTri; t++) if (root[t] >= 0) { const g = target[root[t]]; out.set(g, out.get(g) + 1); }
  const bodies = new Map(), fillAt = new Map();
  for (const [g, n] of out) { bodies.set(g, new Float32Array(n * 9)); fillAt.set(g, 0); }
  for (let t = 0; t < nTri; t++) {
    if (root[t] < 0) continue; const g = target[root[t]], arr = bodies.get(g); let o = fillAt.get(g);
    for (let j = 0; j < 9; j++) arr[o + j] = positions[t * 9 + j]; fillAt.set(g, o + 9);
  }
  const list = [...bodies.values()].sort((a, b) => b.length - a.length);
  return { bodies: list, nonManifold, merged: nb - big.length };
}

// ---------- 3MF with multiple parts ----------
// objects: [{ name, pos (Float32Array), tri (Uint32Array), color: 0xRRGGBB, offset: [x,y,z] }]; offset z is
// replaced so that each part rests exactly on z = 0
// Returns the files of the 3MF package (zipped by the caller). Each part is a separate object with its own
// colour, so parts can be assigned to filaments individually in the slicer.
// Painted triangles in the format of Bambu Studio / OrcaSlicer (paint_color) and PrusaSlicer (mmu_segmentation):
// state = extruder number (1, 2, 3 ...), encoded as usual there: 1 -> "4", 2 -> "8", 3 -> "0C", 4 -> "1C", 5 ->
// "2C" ...
export function paintCode(e) { return e < 3 ? (e << 2).toString(16).toUpperCase() : (e - 3).toString(16).toUpperCase() + 'C'; }
// objects[].paint (optional): Uint8Array per triangle, 0 = unpainted (filament 1), k = palette colour k
// (filament k+1)
// Bambu Studio takes only the geometry from a third-party 3MF, does not create missing filaments and then
// colours everything with filament 1. It does recognise PrusaSlicer's open 3MF format (metadata "Application"
// containing "PrusaSlicer", Metadata/Slic3r_PE_model.config). In that case it
// - creates the required filaments itself,
// - takes the filament per part (extruder) and the painted triangles (slic3rpe:mmu_segmentation).
// PrusaSlicer and OrcaSlicer read the same format directly. Reference: Bambu Studio source (Model.cpp,
// PrusaFileParser::check_3mf_from_prusa, Plater.cpp "add extruder for prusa model").
// Per part: the most frequent filament becomes the part filament (extruder); only deviating triangles are
// painted.
export function build3MFFiles(objects) {
  const enc = new TextEncoder();
  const chunks = []; let buf = '';
  const flush = (force) => { if (force || buf.length > 1 << 20) { chunks.push(enc.encode(buf)); buf = ''; } };
  const esc = (s) => String(s).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
  const hex = (c) => '#' + c.toString(16).padStart(6, '0').toUpperCase() + 'FF';
  // part filament (1-based) = most frequent paint value
  const base = objects.map((o) => {
    if (!o.paint) return 1;
    const cnt = new Uint32Array(256); for (let t = 0; t < o.paint.length; t++) cnt[o.paint[t]]++;
    let best = 0; for (let k = 1; k < 256; k++) if (cnt[k] > cnt[best]) best = k;
    return best + 1;
  });
  buf += '<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="de-DE" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:slic3rpe="http://schemas.slic3r.org/3mf/2017/06">\n';
  buf += '<metadata name="slic3rpe:Version3mf">1</metadata>\n<metadata name="slic3rpe:MmPaintingVersion">1</metadata>\n';
  buf += '<metadata name="Application">Schnittwerk 3D (3MF im PrusaSlicer-Format)</metadata>\n<resources>\n<basematerials id="1">\n';
  for (const o of objects) buf += `<base name="${esc(o.name)}" displaycolor="${hex(o.color)}"/>\n`;
  buf += '</basematerials>\n';
  objects.forEach((o, i) => {
    const off = o.offset || [0, 0, 0];
    // Every part rests exactly on z = 0, taken from the written vertices. Bambu Studio, OrcaSlicer and PrusaSlicer
    // merge all objects of a file into one multi-part object when their lowest points differ (looks_like_multipart_object),
    // which would turn the parts into a single object that cannot be arranged onto separate plates.
    let zMin = Infinity;
    for (let v = 2; v < o.pos.length; v += 3) if (o.pos[v] < zMin) zMin = o.pos[v];
    const dz = Number.isFinite(zMin) ? -zMin : off[2];
    buf += `<object id="${i + 2}" name="${esc(o.name)}" type="model" pid="1" pindex="${i}">\n<mesh>\n<vertices>\n`;
    const P = o.pos;
    for (let v = 0; v < P.length; v += 3) { buf += `<vertex x="${+(P[v] + off[0]).toFixed(4)}" y="${+(P[v + 1] + off[1]).toFixed(4)}" z="${+(P[v + 2] + dz).toFixed(4)}"/>\n`; flush(); }
    buf += '</vertices>\n<triangles>\n';
    const T = o.tri;
    const PT = o.paint || null, bv = base[i] - 1;
    for (let t = 0; t < T.length; t += 3) {
      const v = PT ? PT[t / 3] : bv;
      if (v !== bv) { const c = paintCode(v + 1); buf += `<triangle v1="${T[t]}" v2="${T[t + 1]}" v3="${T[t + 2]}" slic3rpe:mmu_segmentation="${c}" paint_color="${c}"/>\n`; }
      else buf += `<triangle v1="${T[t]}" v2="${T[t + 1]}" v3="${T[t + 2]}"/>\n`;
      flush();
    }
    buf += '</triangles>\n</mesh>\n</object>\n';
  });
  buf += '</resources>\n<build>\n';
  objects.forEach((o, i) => { buf += `<item objectid="${i + 2}" printable="1"/>\n`; });
  buf += '</build>\n</model>\n';
  flush(true);
  const n = chunks.reduce((s, c) => s + c.length, 0), model = new Uint8Array(n); let k = 0; for (const c of chunks) { model.set(c, k); k += c.length; }
  // Part settings in PrusaSlicer format: name and filament (extruder) per part, one volume over all triangles
  let cfg = '<?xml version="1.0" encoding="UTF-8"?>\n<config>\n';
  objects.forEach((o, i) => {
    const nT = o.tri.length / 3;
    cfg += ` <object id="${i + 2}" instances_count="1">\n  <metadata type="object" key="name" value="${esc(o.name)}"/>\n  <metadata type="object" key="extruder" value="${base[i]}"/>\n`;
    cfg += `  <volume firstid="0" lastid="${nT - 1}">\n   <metadata type="volume" key="name" value="${esc(o.name)}"/>\n   <metadata type="volume" key="volume_type" value="ModelPart"/>\n  </volume>\n </object>\n`;
  });
  cfg += '</config>\n';
  return {
    '[Content_Types].xml': enc.encode('<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/><Default Extension="config" ContentType="text/xml"/></Types>'),
    '_rels/.rels': enc.encode('<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>'),
    '3D/3dmodel.model': model,
    'Metadata/Slic3r_PE_model.config': enc.encode(cfg),
  };
}

// Arrange parts on print plates without rotating them. boxes: [{min, max, size}], bed: [x, y].
// Each plate starts with its largest remaining part (by footprint); the next parts are placed next to the
// group with the given gap, choosing the spot that keeps the group's bounding rectangle smallest (ties: closest
// to the first part). Parts that no longer fit go to the next plate. Each finished group is centred on its
// plate.
// Returns per part the translation [dx, dy, dz] (lowest point on z = 0) and the plate index; plate k starts at
// x = k * (bed[0] + plateGap), its lower left corner is (0, 0).
// Parts larger than the bed get a plate of their own; that slot is widened to the part, so the following
// plates start after it instead of overlapping it. rects: slot of each plate (bed-sized, or the part footprint
// when larger), over: the part does not fit the bed.
export function plateLayout(boxes, bed, gap = 5, plateGap = 40) {
  const n = boxes.length, out = boxes.map(() => null), rects = [];
  let cursor = null;
  const g = Math.max(0, gap), edge = Math.min(2, g), eps = 1e-6;
  const W = bed[0] - 2 * edge, H = bed[1] - 2 * edge;
  const order = boxes.map((b, i) => i).sort((a, b) => boxes[b].size[0] * boxes[b].size[1] - boxes[a].size[0] * boxes[a].size[1] || a - b);
  const left = new Set(order);
  let plate = 0;
  while (left.size && plate <= n) {
    const placed = [];
    let U = null; // bounding rectangle of the group [x0, y0, x1, y1]
    for (const i of order) {
      if (!left.has(i)) continue;
      const w = boxes[i].size[0], h = boxes[i].size[1];
      let best = null;
      if (!placed.length) best = [-w / 2, -h / 2]; // oversized parts simply get a plate of their own
      else {
        let bs = Infinity;
        const tryAt = (x, y) => {
          for (const r of placed) if (x < r.x1 + g - eps && r.x0 < x + w + g - eps && y < r.y1 + g - eps && r.y0 < y + h + g - eps) return;
          const uw = Math.max(U[2], x + w) - Math.min(U[0], x), uh = Math.max(U[3], y + h) - Math.min(U[1], y);
          if (uw > W + eps || uh > H + eps) return;
          const cx = x + w / 2, cy = y + h / 2;
          const sc = uw * uh + (cx * cx + cy * cy) * 1e-3;
          if (sc < bs - eps) { bs = sc; best = [x, y]; }
        };
        for (const r of placed) {
          const xs = [r.x0, r.x1 - w, (r.x0 + r.x1 - w) / 2, -w / 2], ys = [r.y0, r.y1 - h, (r.y0 + r.y1 - h) / 2, -h / 2];
          for (const y of ys) { tryAt(r.x1 + g, y); tryAt(r.x0 - g - w, y); }
          for (const x of xs) { tryAt(x, r.y1 + g); tryAt(x, r.y0 - g - h); }
        }
        if (!best) continue; // does not fit on this plate any more
      }
      const [x, y] = best;
      placed.push({ i, x0: x, y0: y, x1: x + w, y1: y + h });
      U = U ? [Math.min(U[0], x), Math.min(U[1], y), Math.max(U[2], x + w), Math.max(U[3], y + h)] : [x, y, x + w, y + h];
      left.delete(i);
    }
    const uw = U[2] - U[0], uh = U[3] - U[1];
    const sw = Math.max(bed[0], uw), sh = Math.max(bed[1], uh);
    const x0 = cursor === null ? bed[0] / 2 - sw / 2 : cursor, cx = x0 + sw / 2, cy = bed[1] / 2;
    cursor = x0 + sw + plateGap;
    rects.push({ x0, y0: cy - sh / 2, x1: x0 + sw, y1: cy + sh / 2, cx, cy, over: uw > bed[0] + eps || uh > bed[1] + eps, parts: placed.map((r) => r.i) });
    const sx = cx - (U[0] + U[2]) / 2, sy = cy - (U[1] + U[3]) / 2;
    for (const r of placed) {
      const bx = boxes[r.i];
      out[r.i] = { off: [r.x0 + sx - bx.min[0], r.y0 + sy - bx.min[1], -bx.min[2]], plate };
    }
    plate++;
  }
  if (!rects.length) rects.push({ x0: 0, y0: 0, x1: bed[0], y1: bed[1], cx: bed[0] / 2, cy: bed[1] / 2, over: false, parts: [] });
  return { items: out, plates: Math.max(1, plate), rects };
}

// ---------- Check before saving ----------
// Plain arrays (vertices, triangles). Checks: each edge exactly once in each direction (watertight, correctly
// oriented), positive volume, loose slivers (separate pieces below 1 mm³ or below 0.1 % of the largest piece),
// degenerate triangles.
export function meshCheck(pos, tri) {
  const nV = pos.length / 3, nT = tri.length / 3;
  const keys = new Float64Array(nT * 3);
  for (let t = 0; t < nT; t++) for (let k = 0; k < 3; k++) { const a = tri[t * 3 + k], b = tri[t * 3 + (k + 1) % 3]; keys[t * 3 + k] = a * nV + b; }
  keys.sort();
  let dup = 0, open = 0;
  const has = (x) => { let lo = 0, hi = keys.length - 1; while (lo <= hi) { const m = (lo + hi) >> 1; if (keys[m] === x) return true; if (keys[m] < x) lo = m + 1; else hi = m - 1; } return false; };
  for (let i = 0; i < keys.length; i++) {
    if (i && keys[i] === keys[i - 1]) { dup++; continue; }
    const a = Math.floor(keys[i] / nV), b = keys[i] - a * nV;
    if (!has(b * nV + a)) open++;
  }
  // Separate pieces via shared vertices (union-find), volume per piece
  const par = new Int32Array(nV); for (let i = 0; i < nV; i++) par[i] = i;
  const find = (x) => { while (par[x] !== x) { par[x] = par[par[x]]; x = par[x]; } return x; };
  for (let t = 0; t < nT; t++) { const a = find(tri[t * 3]), b = find(tri[t * 3 + 1]), c = find(tri[t * 3 + 2]); if (a !== b) par[a] = b; const b2 = find(b); if (find(c) !== b2) par[find(c)] = b2; }
  const vol = new Map(); let total = 0, degen = 0;
  for (let t = 0; t < nT; t++) {
    const a = tri[t * 3] * 3, b = tri[t * 3 + 1] * 3, c = tri[t * 3 + 2] * 3;
    const ax = pos[a], ay = pos[a + 1], az = pos[a + 2], bx = pos[b], by = pos[b + 1], bz = pos[b + 2], cx = pos[c], cy = pos[c + 1], cz = pos[c + 2];
    const v = (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
    const ux = bx - ax, uy = by - ay, uz = bz - az, wx = cx - ax, wy = cy - ay, wz = cz - az;
    if (Math.hypot(uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx) < 1e-12) degen++;
    const r = find(tri[t * 3]); vol.set(r, (vol.get(r) || 0) + v); total += v;
  }
  const vols = [...vol.values()].sort((x, y) => y - x), big = vols[0] || 0;
  const tiny = vols.filter((v) => Math.abs(v) < Math.max(1, big * 0.001));
  return { tris: nT, open, dup, degen, volume: total, bodies: vols.length, tiny: tiny.length, tinyVol: tiny.reduce((s, v) => s + Math.abs(v), 0), inverted: vols.filter((v) => v < -1e-6).length };
}

// ---- Auto-orient ----
// Finds stable poses on the build plate. Candidates are the faces of the convex hull (how a part comes to rest
// on a table); scored by the footprint (area of that hull face) plus how much of the part actually lies flat
// (triangles at most eps above the plate, slope < 15°). Returns up to 5 different poses.
export function orientCandidates(pos, tri, opt = {}) {
  const nT = tri.length / 3, nV = pos.length / 3;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (let i = 0; i < pos.length; i += 3) { const x = pos[i], y = pos[i + 1], z = pos[i + 2]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z; }
  const diag = Math.hypot(x1 - x0, y1 - y0, z1 - z0) || 1;
  const eps = opt.eps ?? Math.max(0.05, Math.min(0.3, diag * 0.001));
  // convex hull, group faces by direction (same plane)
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
  const cand = facets.slice(0, 24).map((f) => { const L = Math.hypot(...f.n); return { d: f.n.map((x) => x / L), support: f.support }; });
  const low = new Uint8Array(nV), cosMax = Math.cos((15 * Math.PI) / 180);
  for (const c of cand) {
    const d = c.d; let hmax = -Infinity, hmin = Infinity;
    for (let i = 0, j = 0; j < nV; i += 3, j++) { const h = pos[i] * d[0] + pos[i + 1] * d[1] + pos[i + 2] * d[2]; low[j] = 0; if (h > hmax) hmax = h; if (h < hmin) hmin = h; }
    const lim = hmax - eps;
    for (let i = 0, j = 0; j < nV; i += 3, j++) if (pos[i] * d[0] + pos[i + 1] * d[1] + pos[i + 2] * d[2] >= lim) low[j] = 1;
    let A = 0;
    for (let t = 0; t < nT; t++) {
      const a = tri[3 * t], b = tri[3 * t + 1], e = tri[3 * t + 2];
      if (!low[a] || !low[b] || !low[e]) continue;
      const a3 = a * 3, b3 = b * 3, e3 = e * 3;
      const ux = pos[b3] - pos[a3], uy = pos[b3 + 1] - pos[a3 + 1], uz = pos[b3 + 2] - pos[a3 + 2], vx = pos[e3] - pos[a3], vy = pos[e3 + 1] - pos[a3 + 1], vz = pos[e3 + 2] - pos[a3 + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, L = Math.hypot(nx, ny, nz);
      if (L < 1e-12 || (nx * d[0] + ny * d[1] + nz * d[2]) / L < cosMax) continue;
      A += L / 2;
    }
    c.area = A; c.h = hmax - hmin;
    // Score: footprint; area lying flat counts double (better bed adhesion, fewer supports)
    c.score = c.support + 2 * A;
  }
  cand.sort((a, b) => b.score - a.score);
  const out = [];
  for (const c of cand) {
    if (out.some((o) => o.d[0] * c.d[0] + o.d[1] * c.d[1] + o.d[2] * c.d[2] > Math.cos((10 * Math.PI) / 180))) continue;
    out.push(c); if (out.length >= (opt.max || 5)) break;
  }
  return out;
}

// ---- Slide-in check ----
// Can mov be pulled straight out of fix (and therefore inserted)? mov is moved step by step along dir; if it
// overlaps fix (intersection volume above a small threshold), it jams there (undercut). If straight does not
// work, oblique directions up to 30° are tried (time budget). fix is trimmed to the neighbourhood. mov and fix
// stay unchanged; the caller releases straight.hit (Manifold of the first overlap).
export function slideCheck(mov, fix0, dir, o = {}) {
  const t0 = performance.now(), budget = o.budget ?? 25000, say = o.progress || (() => {});
  const mb = bbox(mov), L = Math.hypot(...mb.size) * 1.05 + 1;
  const box = W.Manifold.cube(mb.size.map((x) => x + 2 * L), true).translate(mb.min.map((v, k) => (v + mb.max[k]) / 2));
  const fix = fix0.intersect(box); box.delete();
  const thr = Math.max(0.5, mov.volume() * 2e-4);
  const steps = []; for (let t = 0.3; t < L; t = t < 2 ? t + 0.35 : t * 1.4) steps.push(t); steps.push(L);
  const N = norm(dir);
  const a = Math.abs(N[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = norm(cross(N, a)), v = cross(N, u);
  const dirs = [];
  for (const tilt of [10, 20, 30]) for (let az = 0; az < 360; az += 45) {
    const tr = (tilt * Math.PI) / 180, ar = (az * Math.PI) / 180, c = Math.cos(tr), sn = Math.sin(tr);
    dirs.push({ tilt, az, dir: [0, 1, 2].map((k) => N[k] * c + (u[k] * Math.cos(ar) + v[k] * Math.sin(ar)) * sn) });
  }
  const tryDir = (D, keepHit) => {
    for (const t of steps) {
      const m = mov.translate(D.map((x) => x * t)), x = fix.intersect(m); m.delete();
      const vol = x.isEmpty() ? 0 : x.volume();
      if (vol > thr) { if (keepHit) return { free: t, vol, hit: x }; x.delete(); return { free: t, vol, hit: null }; }
      x.delete();
    }
    return { free: Infinity, vol: 0, hit: null };
  };
  say(tl('Steckprüfung: senkrecht zur Schnittfläche …'));
  const straight = tryDir(N, true);
  let best = { tilt: 0, az: 0, dir: N, free: straight.free, vol: straight.vol }, tried = 1;
  if (straight.free !== Infinity) {
    for (const D of dirs) {
      if (performance.now() - t0 > budget) break;
      say(tl('Steckprüfung: schräg {a}° …', { a: D.tilt }));
      const r = tryDir(D.dir, false); tried++;
      if (r.free > best.free) { best = { ...D, free: r.free, vol: r.vol }; if (r.free === Infinity) break; }
    }
  }
  fix.delete();
  return { straight, best, tried, L, ms: Math.round(performance.now() - t0) };
}
