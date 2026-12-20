// ===== Mesh repair: close open or broken meshes (e.g. from AI generators) =====
// Steps: remove duplicate triangles, unify orientation, drop extra triangles on edges with more than two
// neighbours, close holes, orient outward.
import { earClip, isSimple } from './poly2d.js';

const ek = (a, b) => (a < b ? a * 4294967296 + b : b * 4294967296 + a);

export function repairMesh(verts, triIn) {
  const report = { duplicates: 0, flipped: 0, removed: 0, holes: 0, holeTris: 0, inverted: false };
  let nT = triIn.length / 3;
  // 1. Duplicate triangles (same vertices): same direction -> keep one, opposite direction (double wall) ->
  // remove both
  const seen = new Map(); const keep = new Uint8Array(nT).fill(1);
  for (let t = 0; t < nT; t++) {
    const a = triIn[t * 3], b = triIn[t * 3 + 1], c = triIn[t * 3 + 2];
    const s = [a, b, c].sort((x, y) => x - y); const key = s[0] + ',' + s[1] + ',' + s[2];
    const o = seen.get(key);
    if (o === undefined) { seen.set(key, t); continue; }
    report.duplicates++;
    const same = sameOrientation(triIn, o, t);
    keep[t] = 0; if (!same && keep[o]) { keep[o] = 0; }
  }
  let tri = [];
  for (let t = 0; t < nT; t++) if (keep[t]) tri.push(triIn[t * 3], triIn[t * 3 + 1], triIn[t * 3 + 2]);
  nT = tri.length / 3;
  // 2. Edges -> triangles
  let edges = new Map();
  const buildEdges = () => {
    edges = new Map();
    for (let t = 0; t < nT; t++) for (let k = 0; k < 3; k++) {
      const a = tri[t * 3 + k], b = tri[t * 3 + (k + 1) % 3]; const key = ek(a, b);
      let l = edges.get(key); if (!l) { l = []; edges.set(key, l); } l.push(t);
    }
  };
  buildEdges();
  // 3. Unify orientation per connected piece (breadth-first search over edges with exactly two triangles)
  const vis = new Uint8Array(nT);
  for (let s0 = 0; s0 < nT; s0++) {
    if (vis[s0]) continue; vis[s0] = 1; const q = [s0];
    for (let qi = 0; qi < q.length; qi++) {
      const t = q[qi];
      for (let k = 0; k < 3; k++) {
        const a = tri[t * 3 + k], b = tri[t * 3 + (k + 1) % 3];
        const l = edges.get(ek(a, b)); if (l.length !== 2) continue;
        const u = l[0] === t ? l[1] : l[0]; if (vis[u]) continue;
        // The neighbour must use the edge in the opposite direction (b -> a)
        if (hasDirected(tri, u, a, b)) { const x = tri[u * 3 + 1]; tri[u * 3 + 1] = tri[u * 3 + 2]; tri[u * 3 + 2] = x; report.flipped++; }
        vis[u] = 1; q.push(u);
      }
    }
  }
  const nT3 = nT;
  // 4. Each directed edge may occur only once and each edge at most twice: drop extra triangles
  const dir = new Set(); const und = new Map(); const out = [];
  for (let t = 0; t < nT; t++) {
    const v = [tri[t * 3], tri[t * 3 + 1], tri[t * 3 + 2]];
    let ok = true;
    for (let k = 0; k < 3 && ok; k++) { const a = v[k], b = v[(k + 1) % 3]; if (dir.has(a * 4294967296 + b) || (und.get(ek(a, b)) || 0) >= 2) ok = false; }
    if (!ok) { report.removed++; continue; }
    for (let k = 0; k < 3; k++) { const a = v[k], b = v[(k + 1) % 3]; dir.add(a * 4294967296 + b); und.set(ek(a, b), (und.get(ek(a, b)) || 0) + 1); }
    out.push(v[0], v[1], v[2]);
  }
  tri = out; nT = tri.length / 3;
  // 5. Holes: link boundary edges (a->b without b->a) into loops and close them
  const vertsOut = Array.from(verts);
  const fillNext = new Map(); // fill edge b -> a
  for (let t = 0; t < nT; t++) for (let k = 0; k < 3; k++) {
    const a = tri[t * 3 + k], b = tri[t * 3 + (k + 1) % 3];
    if (!dir.has(b * 4294967296 + a)) { let l = fillNext.get(b); if (!l) { l = []; fillNext.set(b, l); } l.push(a); }
  }
  for (const start of [...fillNext.keys()]) {
    while (fillNext.has(start) && fillNext.get(start).length) {
      const loop = [start]; let cur = start; let guard = 0;
      while (guard++ < 1e6) {
        const l = fillNext.get(cur); if (!l || !l.length) break;
        const nx = l.pop(); if (!l.length) fillNext.delete(cur);
        if (nx === start) break;
        const at = loop.indexOf(nx);
        if (at >= 0) { // close a sub-loop right away (vertex touches the hole more than once)
          const sub = loop.splice(at + 1); sub.unshift(nx);
          fillLoop(sub, vertsOut, tri, report);
          cur = nx; continue;
        }
        loop.push(nx); cur = nx;
      }
      if (loop.length >= 3) fillLoop(loop, vertsOut, tri, report);
    }
  }
  // 6. Orient outward (positive volume)
  let vol = 0;
  for (let t = 0; t < tri.length / 3; t++) {
    const a = tri[t * 3] * 3, b = tri[t * 3 + 1] * 3, c = tri[t * 3 + 2] * 3;
    vol += vertsOut[a] * (vertsOut[b + 1] * vertsOut[c + 2] - vertsOut[b + 2] * vertsOut[c + 1]) - vertsOut[a + 1] * (vertsOut[b] * vertsOut[c + 2] - vertsOut[b + 2] * vertsOut[c]) + vertsOut[a + 2] * (vertsOut[b] * vertsOut[c + 1] - vertsOut[b + 1] * vertsOut[c]);
  }
  if (vol < 0) {
    // Counting was relative to the first triangle: if everything gets flipped at the end, the others were the
    // wrong way round
    if (report.flipped) report.flipped = Math.max(0, nT3 - report.flipped); else report.inverted = true; for (let t = 0; t < tri.length / 3; t++) { const x = tri[t * 3 + 1]; tri[t * 3 + 1] = tri[t * 3 + 2]; tri[t * 3 + 2] = x; } }
  return { verts: Float32Array.from(vertsOut), tri: Uint32Array.from(tri), report };
}

function sameOrientation(tri, o, t) {
  const a = tri[o * 3], b = tri[o * 3 + 1], c = tri[o * 3 + 2];
  const x = [tri[t * 3], tri[t * 3 + 1], tri[t * 3 + 2]];
  const i = x.indexOf(a);
  return x[(i + 1) % 3] === b && x[(i + 2) % 3] === c;
}
function hasDirected(tri, t, a, b) {
  for (let k = 0; k < 3; k++) if (tri[t * 3 + k] === a && tri[t * 3 + (k + 1) % 3] === b) return true;
  return false;
}

// Close a hole: project onto the best-fit plane and ear-clip; if that fails, use a fan around the centre
function fillLoop(loop, V, tri, report) {
  const n = loop.length; if (n < 3) return;
  report.holes++;
  if (n === 3) { tri.push(loop[0], loop[1], loop[2]); report.holeTris++; return; }
  const P = loop.map((v) => [V[v * 3], V[v * 3 + 1], V[v * 3 + 2]]);
  const N = [0, 0, 0]; const c = [0, 0, 0];
  for (let i = 0; i < n; i++) { const p = P[i], q = P[(i + 1) % n]; N[0] += (p[1] - q[1]) * (p[2] + q[2]); N[1] += (p[2] - q[2]) * (p[0] + q[0]); N[2] += (p[0] - q[0]) * (p[1] + q[1]); for (let k = 0; k < 3; k++) c[k] += p[k] / n; }
  const l = Math.hypot(...N) || 1; const w = N.map((x) => x / l);
  const ref = Math.abs(w[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  let u = [ref[1] * w[2] - ref[2] * w[1], ref[2] * w[0] - ref[0] * w[2], ref[0] * w[1] - ref[1] * w[0]]; const lu = Math.hypot(...u); u = u.map((x) => x / lu);
  const v2 = [w[1] * u[2] - w[2] * u[1], w[2] * u[0] - w[0] * u[2], w[0] * u[1] - w[1] * u[0]];
  const poly = P.map((p) => [(p[0] - c[0]) * u[0] + (p[1] - c[1]) * u[1] + (p[2] - c[2]) * u[2], (p[0] - c[0]) * v2[0] + (p[1] - c[1]) * v2[1] + (p[2] - c[2]) * v2[2]]);
  const ears = n <= 3000 && isSimple(poly) ? earClip(poly) : null;
  if (ears) {
    // earClip returns triangles in polygon order; the loop has the orientation of the missing surface
    for (const [a, b, cc] of ears) tri.push(loop[a], loop[b], loop[cc]);
    report.holeTris += ears.length;
    return;
  }
  const ci = V.length / 3; V.push(c[0], c[1], c[2]);
  for (let i = 0; i < n; i++) tri.push(loop[i], loop[(i + 1) % n], ci);
  report.holeTris += n;
}
