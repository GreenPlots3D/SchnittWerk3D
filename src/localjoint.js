// Connectors on large meshes, computed locally. Building in, editing or removing a connector only changes the
// parts in a small zone around it, yet a boolean on the whole part rebuilds millions of triangles. Here each part
// is cut with boxes around the connectors (boxclip.js): the booleans run on the small closed pieces inside the
// boxes, which are then stitched back onto the unchanged rest. Every step is checked (seams, volume); on any
// doubt a LocalMiss is thrown and the caller falls back to the boolean on the whole part.
import * as C from './core.js';
import { clipToBox, stitch, LocalMiss, meshVolume, pieces as meshPieces } from './boxclip.js';
import { transferPaint } from './region.js';

// zone: every shape of a connector grown by 0.6 mm (C.zoneHull); the parts as they were are kept grown by 1 mm
const ZONE_PLUS = 1;
let W = null;
export function initLocalJoint(wasm) { W = wasm; }
export { LocalMiss };

const bbUnion = (a, b) => (a ? { min: [0, 1, 2].map((k) => Math.min(a.min[k], b.min[k])), max: [0, 1, 2].map((k) => Math.max(a.max[k], b.max[k])) } : { min: b.min.slice(), max: b.max.slice() });
const bbGrow = (b, d) => ({ min: b.min.map((x) => x - d), max: b.max.map((x) => x + d) });
const bbHit = (a, b) => [0, 1, 2].every((k) => a.min[k] <= b.max[k] && b.min[k] <= a.max[k]);
const bbInside = (a, b) => [0, 1, 2].every((k) => a.min[k] >= b.min[k] && a.max[k] <= b.max[k]);
const toArr = (m) => {
  const fm = m.getMesh(), np = fm.numProp, vp = fm.vertProperties, pos = new Float32Array(vp.length / np * 3);
  for (let i = 0, j = 0; i < vp.length; i += np, j += 3) { pos[j] = vp[i]; pos[j + 1] = vp[i + 1]; pos[j + 2] = vp[i + 2]; }
  return { pos, tri: new Uint32Array(fm.triVerts) };
};
const fromArr = (a) => new W.Manifold(new W.Mesh({ numProp: 3, vertProperties: a.pos, triVerts: a.tri }));
function arrBox(pos) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3) for (let k = 0; k < 3; k++) { const v = pos[i + k]; if (v < min[k]) min[k] = v; if (v > max[k]) max[k] = v; }
  return { min, max };
}
// Several closed meshes as one (they do not overlap: one per box)
function concat(list) {
  list = list.filter((x) => x && x.tri.length);
  const nP = list.reduce((s, x) => s + x.pos.length, 0), nT = list.reduce((s, x) => s + x.tri.length, 0);
  const pos = new Float32Array(nP), tri = new Uint32Array(nT);
  let op = 0, ot = 0;
  for (const x of list) { pos.set(x.pos, op); for (let i = 0; i < x.tri.length; i++) tri[ot + i] = x.tri[i] + op / 3; op += x.pos.length; ot += x.tri.length; }
  return { pos, tri };
}

// Boxes around groups of tools (each item: { box, ... }): grown by pad, merged where they touch
function windows(items, pad) {
  const wins = items.map((it) => ({ box: bbGrow(it.box, pad), items: [it] }));
  for (let again = true; again;) {
    again = false;
    for (let i = 0; i < wins.length && !again; i++) for (let j = i + 1; j < wins.length; j++) {
      if (!bbHit(bbGrow(wins[i].box, 0.5), wins[j].box)) continue;
      wins[i] = { box: bbUnion(wins[i].box, wins[j].box), items: [...wins[i].items, ...wins[j].items] };
      wins.splice(j, 1); again = true; break;
    }
  }
  return wins;
}

// Cut every part (arrays { pos, tri }) with the box of each window and run fn(nears, win) on the closed pieces
// inside; fn returns { outs: new pieces (Manifolds, consumed here), commit() } and must not consume anything else,
// so a window can be tried again. Each window is stitched and checked right away; when the seams do not fit (a
// surface running exactly along a box side, or the geometry kernel merging vertices there), the window is tried
// again with a slightly larger box. Tools must stay inside the box. A part may carry paint (colour index per
// triangle): triangles of the rest keep theirs, new ones inside a box take it from the piece that was there.
function runWindows(parts, wins, fn, toolBox) {
  let cur = parts.map((p) => ({ pos: p.pos, tri: p.tri, paint: p.paint || null }));
  const vols = cur.map(() => null); // volume of each part as it is now (a full pass, so kept between windows)
  const base = wins.map((w) => w.box);
  wins.forEach((w, wi) => {
    let done = false, why = '';
    for (const g of [0, 0.37, 0.9, 1.9, 3.7]) {
      const bx = g ? bbGrow(base[wi], g) : base[wi];
      if (g && wins.some((o, oi) => oi !== wi && bbHit(bbGrow(bx, 0.5), oi < wi ? o.box : base[oi]))) break;
      let nears = [], outs = null;
      try {
        const clips = cur.map((c) => clipToBox(c.pos, c.tri, bx, c));
        const inner = bbGrow(bx, -1e-3);
        if (!bbInside(toolBox(w), inner)) throw new LocalMiss('tool outside box');
        nears = clips.map((c) => {
          if (!c.near.tri.length) return null;
          try { return new W.Manifold(new W.Mesh({ numProp: 3, vertProperties: c.near.pos, triVerts: c.near.tri })); } catch (e) { throw new LocalMiss('near ' + (e.code || e.message)); }
        });
        const v0 = nears.map((m) => (m ? m.volume() : 0));
        const r = fn(nears, w); outs = r.outs;
        const next = outs.map((m, i) => {
          if (!m) { if (nears[i]) throw new LocalMiss('piece lost'); return cur[i]; }
          const b = m.boundingBox();
          // nothing may grow out of the box: the cap faces on its sides must come back unchanged
          if (b.max[0] >= b.min[0] && !bbInside(b, bbGrow(clips[i].box, 1e-4))) throw new LocalMiss('result outside box');
          const st = stitch(clips[i].pos, clips[i].outer, [{ clip: clips[i], mesh: m.getMesh() }]);
          // the stitched part must have exactly the volume of the old one plus the change inside the box
          if (vols[i] === null) vols[i] = meshVolume(cur[i].pos, cur[i].tri);
          const want = vols[i] + m.volume() - v0[i], got = meshVolume(st.pos, st.tri);
          if (Math.abs(got - want) > 1e-6 * Math.abs(want) + 0.05) throw new LocalMiss('volume');
          st.vol = got;
          if (cur[i].paint) st.paint = carryPaint(cur[i].paint, clips[i], st);
          return st;
        });
        r.commit(); next.forEach((st, i) => { if (st !== cur[i]) vols[i] = st.vol; }); cur = next; w.box = bx; done = true;
      } catch (e) { if (!(e instanceof LocalMiss)) throw e; why = e.message; }
      finally { nears.forEach((m) => m && m.delete()); (outs || []).forEach((m) => m && m.delete()); }
      if (done) break;
    }
    if (!done) throw new LocalMiss(why || 'no clean box');
  });
  const boxes = wins.map((w) => bbGrow(w.box, 0.5));
  return cur.map((m) => dropFlatShells({ pos: m.pos, tri: m.tri, paint: m.paint || null }, boxes));
}
function carryPaint(paint, clip, st) {
  const nO = clip.outer.length / 3, out = new Uint8Array(st.tri.length / 3);
  for (let k = 0; k < nO; k++) out[k] = paint[clip.srcOut[k]];
  const np = new Uint8Array(clip.srcNear.length);
  for (let k = 0; k < np.length; k++) { const s = clip.srcNear[k]; if (s >= 0) np[k] = paint[s]; }
  out.set(transferPaint(clip.near.pos, clip.near.tri, np, st.pos, st.tri.subarray(nO * 3)), nO);
  return out;
}
// Stitching along a box side can leave a closed shell of a few triangles without volume (a flat sliver where
// the box side met the surface); it would show up as an extra body. Shells with real volume stay. Such slivers
// only arise inside the boxes, so only the triangles there are examined: a group of them that is closed on its
// own (no edge leads to a triangle outside the group) is a separate shell.
function dropFlatShells(m, boxes) {
  const P = m.pos, T = m.tri, nV = P.length / 3;
  const inV = new Uint8Array(nV);
  for (let v = 0, i = 0; v < nV; v++, i += 3) {
    const x = P[i], y = P[i + 1], z = P[i + 2];
    for (const b of boxes) if (x >= b.min[0] && x <= b.max[0] && y >= b.min[1] && y <= b.max[1] && z >= b.min[2] && z <= b.max[2]) { inV[v] = 1; break; }
  }
  const sub = [];
  for (let t = 0; t < T.length; t += 3) if (inV[T[t]] && inV[T[t + 1]] && inV[T[t + 2]]) sub.push(t / 3);
  if (!sub.length) return m;
  const par = new Map(), find = (x) => { let r = x; while (par.get(r) !== r) r = par.get(r); while (par.get(x) !== r) { const nx = par.get(x); par.set(x, r); x = nx; } return r; };
  for (const t of sub) for (let k = 0; k < 3; k++) { const v = T[t * 3 + k]; if (!par.has(v)) par.set(v, v); }
  for (const t of sub) { const a = find(T[t * 3]), b = find(T[t * 3 + 1]); if (a !== b) par.set(a, b); const c = find(T[t * 3 + 2]), b2 = find(b); if (c !== b2) par.set(c, b2); }
  // directed edges of the group: in a closed shell every edge has its reverse within the same group
  const edges = new Set();
  for (const t of sub) for (let k = 0; k < 3; k++) edges.add(T[t * 3 + k] + ',' + T[t * 3 + (k + 1) % 3]);
  const info = new Map();
  for (const t of sub) {
    const r = find(T[t * 3]);
    let e = info.get(r); if (!e) { e = { vol: 0, cnt: 0, open: false }; info.set(r, e); }
    const a = T[t * 3] * 3, b = T[t * 3 + 1] * 3, c = T[t * 3 + 2] * 3;
    e.vol += P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c]);
    e.cnt++;
    if (!e.open) for (let k = 0; k < 3; k++) if (!edges.has(T[t * 3 + (k + 1) % 3] + ',' + T[t * 3 + k])) { e.open = true; break; }
  }
  const drop = new Set();
  for (const [r, e] of info) if (!e.open && Math.abs(e.vol / 6) <= 1e-3 && e.cnt <= 64) drop.add(r);
  if (!drop.size) return m;
  const kill = new Uint8Array(T.length / 3);
  for (const t of sub) if (drop.has(find(T[t * 3]))) kill[t] = 1;
  const tri = [], pnt = []; for (let t = 0; t < kill.length; t++) if (!kill[t]) { tri.push(T[t * 3], T[t * 3 + 1], T[t * 3 + 2]); if (m.paint) pnt.push(m.paint[t]); }
  return { pos: P, tri: Uint32Array.from(tri), paint: m.paint ? Uint8Array.from(pnt) : null };
}

// Build connectors into A and B (arrays) locally. Same result as C.applyJoint plus the recessed number, with the
// zone and both parts inside it as they were before (for removing the connectors later).
// label: { a: Manifold, b: Manifold } shapes to recess (consumed). Returns { a, b, clashes, screws, zone, before }.
export function jointLocal(A, B, pins, o, label, wantZone) {
  if (o.mode === 'screw' && !o.screwPlan) { if (label) { label.a.delete(); label.b.delete(); } throw new LocalMiss('screw plan'); }
  const T = C.connectorTools(null, null, pins, { ...o, wantZone: true });
  // plus: the zone grown a little more, for the parts as they were (see jointRemoveLocal)
  const items = T.groups.map((g) => { const plus = C.zoneHull([...g.holes, ...g.pegs, ...g.inserts.map((x) => x.m), ...g.holesA], ZONE_PLUS); return { g, plus, box: plus.boundingBox() }; });
  if (label) { const z = C.zoneHull([label.a, label.b]), plus = C.zoneHull([label.a, label.b], ZONE_PLUS); items.push({ g: { holes: [], pegs: [], inserts: [], holesA: [], zone: z }, plus, label, box: plus.boundingBox() }); }
  const free = () => {
    for (const it of items) { const g = it.g; [...g.holes, ...g.pegs, ...g.holesA, ...g.inserts.map((x) => x.m)].forEach((m) => m.delete()); g.zone.delete(); it.plus.delete(); }
    if (label) { label.a.delete(); label.b.delete(); }
  };
  try {
    if (!items.length) throw new LocalMiss('nothing to do');
    const wins = windows(items, 0.5);
    let clashes = 0;
    const before = [[], []];
    const clone = (m) => m.translate([0, 0, 0]);
    const [a, b] = runWindows([A, B], wins, ([nA, nB], w) => {
      if (!nA || !nB) throw new LocalMiss('empty near');
      const groups = w.items.filter((it) => !it.label).map(({ g }) => ({ holes: g.holes.map(clone), pegs: g.pegs.map(clone), holesA: g.holesA.map(clone), inserts: g.inserts.map((x) => ({ m: clone(x.m), both: x.both })) }));
      const r = C.applyTools(clone(nA), clone(nB), groups, o);
      let ra = r.A, rb = r.B;
      const lab = w.items.some((it) => it.label);
      if (lab) { const a2 = ra.subtract(label.a), b2 = rb.subtract(label.b); ra.delete(); rb.delete(); ra = a2; rb = b2; }
      let crops = null;
      if (wantZone) {
        // the parts as they were, a little beyond the zone (where nothing changes): restoring then adds a solid
        // that overlaps the rest instead of one whose faces touch it exactly
        const Z = W.Manifold.union(w.items.map((it) => it.plus));
        crops = [nA, nB].map((n) => { const c = n.intersect(Z); const x = toArr(c); c.delete(); return x; });
        Z.delete();
      }
      return { outs: [ra, rb], commit: () => { clashes += r.clashes; if (crops) { before[0].push(crops[0]); before[1].push(crops[1]); } } };
    }, (w) => w.items.reduce((bb, it) => bbUnion(bb, it.box), null));
    let zone = null;
    if (wantZone) {
      const Z = W.Manifold.union(items.map((it) => it.g.zone));
      zone = { mesh: toArr(Z), a: { hi: concat(before[0]) }, b: { hi: concat(before[1]) } };
      Z.delete();
    }
    return { a, b, clashes, screws: T.screws, zone };
  } finally { free(); }
}

// Separate closed pieces of a mesh, each with its triangles and bounding box
function meshComps(m) {
  if (!m || !m.tri.length) return [];
  const { lab, n } = meshPieces(m.tri, m.pos.length / 3);
  const tris = Array.from({ length: n }, () => []);
  for (let t = 0; t < lab.length; t++) tris[lab[t]].push(m.tri[t * 3], m.tri[t * 3 + 1], m.tri[t * 3 + 2]);
  return tris.map((tri) => { const pts = []; for (const v of tri) pts.push(m.pos[v * 3], m.pos[v * 3 + 1], m.pos[v * 3 + 2]); return { tri, box: arrBox(pts) }; });
}
// Take connectors out again locally: inside the zone each part gets back what it was before,
// X' = (X - Z) + X_before. parts: [{ x: arrays, before: arrays }]. Returns the new arrays.
// The before part may reach a little beyond the zone (see jointLocal): there it equals X, which avoids faces
// that touch exactly.
export function jointRemoveLocal(zone, parts) {
  // a box around each piece of the zone (one per connector) and the before pieces that belong to it
  const items = meshComps(zone).map((c) => ({ box: c.box, zt: c.tri, bt: parts.map(() => []) }));
  parts.forEach((p, i) => {
    for (const c of meshComps(p.before)) {
      let it = items.find((x) => bbHit(c.box, x.box));
      if (!it) { it = { box: c.box, zt: [], bt: parts.map(() => []) }; items.push(it); }
      it.box = bbUnion(it.box, c.box); it.bt[i].push(...c.tri);
    }
  });
  // a box clearly larger than the one used for building in: its sides would otherwise run along the seams that
  // box left in the surface
  const wins = windows(items, 0.83);
  return runWindows(parts.map((p) => p.x), wins, (nears, w) => {
    if (nears.some((N) => !N)) throw new LocalMiss('empty near');
    // the stored pieces exactly as they are (trimming them with the box would re-mesh their faces)
    const zt = w.items.flatMap((it) => it.zt);
    const Zw = zt.length ? fromArr({ pos: zone.pos, tri: Uint32Array.from(zt) }) : null;
    try {
      const outs = nears.map((N, i) => {
        const bt = w.items.flatMap((it) => it.bt[i]);
        const cut = Zw ? N.subtract(Zw) : N.translate([0, 0, 0]);
        if (!bt.length) return cut;
        const bw = fromArr({ pos: parts[i].before.pos, tri: Uint32Array.from(bt) });
        const out = cut.add(bw); cut.delete(); bw.delete();
        return out;
      });
      return { outs, commit: () => {} };
    } finally { if (Zw) Zw.delete(); }
  }, (w) => w.items.reduce((bb, it) => bbUnion(bb, it.box), null));
}
