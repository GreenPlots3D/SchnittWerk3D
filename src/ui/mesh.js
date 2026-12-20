// Mesh data: working mesh (MeshPart), full-resolution arrays, conversions between arrays, manifolds and three.js geometry
import * as THREE from 'three';
import * as C from '../core.js';
import { creasedNormals } from '../normals.js';
import { $, W } from './context.js';
import { exportArrays } from './paint.js';
import { tl } from '../i18n.js';

// ---------- Working mesh in the window as plain triangles ----------
// The window holds only the triangles and computes dimensions, volume and area itself. Building a Manifold
// object for every part would block the window for about a second on large meshes. Everything that needs real
// geometry (cutting, drilling connectors, simplifying) runs in the worker (worker.js) and returns triangles
// again.
class MeshPart {
  constructor(pos, tri) { this.pos = pos; this.tri = tri; this._bb = null; this._va = null; }
  getMesh() { return { numProp: 3, vertProperties: this.pos, triVerts: this.tri }; }
  numTri() { return this.tri.length / 3; }
  numVert() { return this.pos.length / 3; }
  isEmpty() { return this.tri.length === 0; }
  status() { return 0; }
  delete() { /* nothing to release, the memory belongs to JavaScript */ }
  boundingBox() {
    if (!this._bb) { const P = this.pos, mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity]; for (let i = 0; i < P.length; i += 3) for (let k = 0; k < 3; k++) { const v = P[i + k]; if (v < mn[k]) mn[k] = v; if (v > mx[k]) mx[k] = v; } this._bb = { min: mn, max: mx }; }
    return this._bb;
  }
  volume() { if (!this._va) this._va = volArea(this); return this._va.v; }
  surfaceArea() { if (!this._va) this._va = volArea(this); return this._va.a; }
  translate(t) { const P = Float32Array.from(this.pos); for (let i = 0; i < P.length; i += 3) { P[i] += t[0]; P[i + 1] += t[1]; P[i + 2] += t[2]; } return new MeshPart(P, this.tri); }
  scale(k) { const s = Array.isArray(k) ? k : [k, k, k]; const P = Float32Array.from(this.pos); for (let i = 0; i < P.length; i += 3) { P[i] *= s[0]; P[i + 1] *= s[1]; P[i + 2] *= s[2]; } return new MeshPart(P, this.tri); }
}
const isMeshPart = (m) => m instanceof MeshPart;
// A real geometry object only for small things in the window (loose dowels) and test hooks
export const realFromArrays = (a) => new W.Manifold(new W.Mesh({ numProp: 3, vertProperties: a.pos, triVerts: a.tri }));
export function realManifold(m) { return isMeshPart(m) ? realFromArrays(m) : m; }
export function meshArrays(m) {
  // Copy, because callers often transfer the buffers to the worker and the part must keep them
  if (isMeshPart(m)) return { pos: Float32Array.from(m.pos), tri: Uint32Array.from(m.tri) };
  const mesh = m.getMesh();
  const np = mesh.numProp, vp = mesh.vertProperties;
  const pos = new Float32Array((vp.length / np) * 3);
  for (let i = 0, j = 0; i < vp.length; i += np, j += 3) { pos[j] = vp[i]; pos[j + 1] = vp[i + 1]; pos[j + 2] = vp[i + 2]; }
  return { pos, tri: new Uint32Array(mesh.triVerts) };
}
// smooth: smooth normals (organic models); otherwise creased from 35° (technical parts keep sharp edges)
export function geomFromArrays(a, smooth, disp = null) {
  if (disp) { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(disp.pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(disp.normal, 3)); g.setIndex(new THREE.BufferAttribute(disp.tri, 1)); return g; }
  // Smooth shading, but real edges (hole rims, cut edges, pins) stay sharp, so magnet holes do not look as if
  // they had a step; flat cut faces are shaded with their exact plane normal.
  const r = creasedNormals(a.pos, a.tri, smooth ? 45 : 35);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(r.pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(r.normal, 3)); g.setIndex(new THREE.BufferAttribute(r.tri, 1));
  return g;
}
export function geomFromManifold(m, smooth = false) { return geomFromArrays(meshArrays(m), smooth); }

// ---------- Full resolution ----------
// Each part has a working mesh p.m (at most "Max. triangles") and, if the original is finer, p.hi = { mesh:
// {pos, tri} | null, man: Manifold | null } in full resolution for display, cutting and export.
export function hiArrays(p) { if (!p.hi) return null; if (!p.hi.mesh) p.hi.mesh = meshArrays(p.hi.man); return p.hi.mesh; }
export function hiManifold(p) {
  if (!p.hi) return realManifold(p.m);
  if (!p.hi.man) { const a = p.hi.mesh; p.hi.man = new W.Manifold(new W.Mesh({ numProp: 3, vertProperties: a.pos, triVerts: a.tri })); }
  return p.hi.man;
}
// Volume and surface area directly from the triangles, so the full-resolution original never has to be built as
// a geometry object in the window (that would exhaust the WebAssembly memory after a few cuts).
export function volArea(a) {
  const P = a.pos, T = a.tri; let v = 0, ar = 0;
  for (let i = 0; i < T.length; i += 3) {
    const i0 = T[i] * 3, i1 = T[i + 1] * 3, i2 = T[i + 2] * 3;
    const ax = P[i0], ay = P[i0 + 1], az = P[i0 + 2], bx = P[i1] - ax, by = P[i1 + 1] - ay, bz = P[i1 + 2] - az, cx = P[i2] - ax, cy = P[i2 + 1] - ay, cz = P[i2 + 2] - az;
    const nx = by * cz - bz * cy, ny = bz * cx - bx * cz, nz = bx * cy - by * cx;
    ar += Math.hypot(nx, ny, nz) / 2; v += (ax * nx + ay * ny + az * nz) / 6;
  }
  return { v, a: ar };
}
export function partSTL(p) { const a = exportArrays(p); return C.toSTLArrays(a.pos, a.tri, p.name); }
export function partTriCount(p) { const a = p.hi && (p.hi.mesh || null); return a ? a.tri.length / 3 : p.hi ? p.hi.man.numTri() : p.m.numTri(); }
export const maxTriSetting = () => Number($('maxTri').value) || 0;
export const fromArrays = (a) => new MeshPart(a.pos, a.tri);
// Convert a geometry library result (STEP/3MF loaded in the window, sample figure) into triangles and release it
export function toMeshPart(m) { if (!m || isMeshPart(m)) return m; const a = meshArrays(m); m.delete(); return fromArrays(a); }
export function hiToArrays(hi) { if (hi && hi.man && !hi.mesh) { hi.mesh = meshArrays(hi.man); hi.man.delete(); hi.man = null; } return hi; }
function centerOfArrays(pos) {
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3) for (let k = 0; k < 3; k++) { const v = pos[i + k]; if (v < mn[k]) mn[k] = v; if (v > mx[k]) mx[k] = v; }
  return [0, 1, 2].map((k) => (mn[k] + mx[k]) / 2);
}
// Convert a result from the worker into parts. loParts: matching working-mesh parts (order does not matter)
export const breathe = () => new Promise((r) => setTimeout(r, 0));
export async function partsFromWorker(wparts, loParts) {
  const mt = maxTriSetting();
  let match = null;
  if (loParts && loParts.length === wparts.length) {
    const lc = loParts.map((m) => { const b = C.bbox(m); return [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2]; });
    const used = new Set();
    match = wparts.map((wp) => {
      const hc = centerOfArrays(wp.hi.pos); let bi = -1, bd = Infinity;
      lc.forEach((c, i) => { if (used.has(i)) return; const d = Math.hypot(c[0] - hc[0], c[1] - hc[1], c[2] - hc[2]); if (d < bd) { bd = d; bi = i; } });
      used.add(bi); return loParts[bi];
    });
  } else if (loParts) loParts.forEach((m) => m.delete());
  // Part by part with a pause, so the window does not freeze when splitting a large model
  const out = [];
  for (let i = 0; i < wparts.length; i++) { if (i) await breathe(); out.push(one(wparts[i], i)); }
  return out;
  function one(wp, i) {
    const lo = match ? match[i] : null;
    // Without an original: the triangles from the worker are the part; colours fit without conversion (same
    // order)
    if (!mt || wp.hi.tri.length / 3 <= mt) return { m: fromArrays(wp.hi), hi: null, paint: wp.paint && wp.paint.some((v) => v) ? wp.paint : null, _disp: wp.disp || null };
    if (!lo && !wp.lo) throw new Error(tl('Interner Fehler: Rechennetz fehlt im Ergebnis aus dem Hintergrund.'));
    const m = lo || fromArrays(wp.lo);
    return { m, hi: { mesh: wp.hi, man: null }, paint: wp.paint && wp.paint.some((v) => v) ? wp.paint : null, _disp: wp.disp || null };
  }
}