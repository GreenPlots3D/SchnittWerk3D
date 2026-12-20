// ===== Automatic split into build-volume sized parts =====
// Beam search over plane cuts in the spirit of "Chopper" (Luo et al. 2012), evaluated on a coarse copy of the
// part so the search stays fast on large models. The chosen plan is then replayed on the full-resolution mesh
// with connectors.
//
// Parts may be rotated about the vertical axis on the plate (this changes neither layers nor supports), so a
// part fits when some yaw angle brings its footprint inside the bed. Tipping a part over (another axis up) is
// optional because it changes overhangs and supports.
//
// Plan score (lower is better): number of parts first, then the seam cost of all cuts. Seam cost prefers short,
// smooth seams at narrow spots (necks), seams that face away from the viewer and cut faces that can hold a
// connector.
import { bbox, basisFromW, worldToFrame, simplifyToBudget, sectionInRadius, autoConnDims, applyConnectorsExt, pickSpreadExt } from './core.js';

let W = null;
export function initChop(wasm) { W = wasm; }

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const ANG = 90; // yaw angles 0..178 deg in 2 deg steps
const COS = new Float64Array(ANG), SIN = new Float64Array(ANG);
for (let k = 0; k < ANG; k++) { COS[k] = Math.cos((k * Math.PI) / ANG); SIN[k] = Math.sin((k * Math.PI) / ANG); }

// Up axes a part may be printed with: z only, or all three when tipping is allowed.
// Each entry: up vector and two in-plane axes for the footprint.
const UPS = [
  { up: [0, 0, 1], a: [1, 0, 0], b: [0, 1, 0] },
  { up: [1, 0, 0], a: [0, 1, 0], b: [0, 0, 1] },
  { up: [0, 1, 0], a: [0, 0, 1], b: [1, 0, 0] },
];

// Support values of a point set: per up axis min/max height and per yaw angle min/max of the projection.
// Layout: [hMin, hMax, then ANG pairs (min, max)] per up axis.
const SUP = 2 + 2 * ANG;
function emptySupport(nUp) { const s = new Float64Array(SUP * nUp); for (let u = 0; u < nUp; u++) for (let i = 0; i < SUP; i += 2) { s[u * SUP + i] = Infinity; s[u * SUP + i + 1] = -Infinity; } return s; }
function addPoint(s, nUp, x, y, z) {
  for (let u = 0; u < nUp; u++) {
    const U = UPS[u], o = u * SUP;
    const h = x * U.up[0] + y * U.up[1] + z * U.up[2];
    if (h < s[o]) s[o] = h; if (h > s[o + 1]) s[o + 1] = h;
    const pa = x * U.a[0] + y * U.a[1] + z * U.a[2], pb = x * U.b[0] + y * U.b[1] + z * U.b[2];
    for (let k = 0; k < ANG; k++) {
      const t = pa * COS[k] + pb * SIN[k], j = o + 2 + 2 * k;
      if (t < s[j]) s[j] = t; if (t > s[j + 1]) s[j + 1] = t;
    }
  }
}

// Best orientation for a support record. lim: usable build volume [X, Y, Z].
// Returns { fits, est (estimated number of parts), up, yaw (rad), size }.
function fitFromSupport(s, nUp, lim) {
  let best = null;
  for (let u = 0; u < nUp; u++) {
    const o = u * SUP, h = s[o + 1] - s[o];
    if (!(h >= 0)) continue;
    for (let k = 0; k < ANG; k++) {
      const k2 = (k + ANG / 2) % ANG;
      const ex = s[o + 3 + 2 * k] - s[o + 2 + 2 * k], ey = s[o + 3 + 2 * k2] - s[o + 2 + 2 * k2];
      const est = Math.ceil(ex / lim[0] - 1e-9) * Math.ceil(ey / lim[1] - 1e-9) * Math.ceil(h / lim[2] - 1e-9);
      const fits = ex <= lim[0] && ey <= lim[1] && h <= lim[2];
      // Prefer: fits, fewest estimated parts, then the smallest overflow, then the smallest footprint
      const over = Math.max(0, ex - lim[0]) + Math.max(0, ey - lim[1]) + Math.max(0, h - lim[2]);
      const key = (fits ? 0 : 1e9) + est * 1e6 + over * 10 + (ex * ey) * 1e-6 + u * 1e-9;
      if (!best || key < best.key) best = { key, fits, est: Math.max(1, est), up: u, yaw: (k * Math.PI) / ANG, size: [ex, ey, h] };
    }
  }
  return best;
}

function vertsOf(m) {
  const mesh = m.getMesh(), np = mesh.numProp, vp = mesh.vertProperties, n = vp.length / np;
  const P = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { P[i * 3] = vp[i * np]; P[i * 3 + 1] = vp[i * np + 1]; P[i * 3 + 2] = vp[i * np + 2]; }
  return P;
}

// Piece record of the search: coarse manifold plus fit information
function makePiece(m, ctx) {
  const P = vertsOf(m);
  const s = emptySupport(ctx.nUp);
  for (let i = 0; i < P.length; i += 3) addPoint(s, ctx.nUp, P[i], P[i + 1], P[i + 2]);
  const fit = fitFromSupport(s, ctx.nUp, ctx.lim);
  const b = bbox(m);
  return { m, P, fit, vol: m.volume(), center: [0, 1, 2].map((k) => (b.min[k] + b.max[k]) / 2), box: b };
}

// Candidate cut directions: vertical cuts at 15 deg steps plus the two axes of the part's best yaw, and the
// horizontal cut. Tipping adds the oblique diagonals.
function candidateDirs(pc, ctx) {
  const dirs = [[0, 0, 1]];
  const add = (d) => { d = norm(d); if (!dirs.some((e) => Math.abs(dot(e, d)) > 0.995)) dirs.push(d); };
  if (pc.fit.up === 0) { const y = pc.fit.yaw; add([Math.cos(y), Math.sin(y), 0]); add([-Math.sin(y), Math.cos(y), 0]); }
  for (let a = 0; a < 180; a += 15) add([Math.cos((a * Math.PI) / 180), Math.sin((a * Math.PI) / 180), 0]);
  if (ctx.tip) for (const d of [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1]]) add(d);
  return dirs;
}

// Outline measures of a section: per component perimeter, convex hull perimeter, area, visible seam length
function sectionMeasures(cs, basis, view) {
  const comps = cs.decompose();
  const out = [];
  for (const c of comps) {
    const polys = c.toPolygons();
    let L = 0, vis = 0;
    const pts = [];
    for (const poly of polys) {
      for (let i = 0; i < poly.length; i++) {
        const p = poly[i], q = poly[(i + 1) % poly.length];
        const dx = q[0] - p[0], dy = q[1] - p[1], l = Math.hypot(dx, dy);
        L += l; pts.push(p);
        if (view && l > 0) {
          // Outward normal of a counter-clockwise outline edge; holes run clockwise, so this also holds there
          const ox = dy / l, oy = -dx / l;
          const w = [basis.u[0] * ox + basis.v[0] * oy, basis.u[1] * ox + basis.v[1] * oy, basis.u[2] * ox + basis.v[2] * oy];
          vis += l * Math.max(0, -dot(w, view));
        }
      }
    }
    out.push({ cs: c, L, Lh: hullPerimeter(pts), area: c.area(), vis: view ? vis * Math.PI : L });
  }
  return out;
}
function hullPerimeter(pts) {
  if (pts.length < 3) return 0;
  const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const q of p) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  const h = lo.slice(0, -1).concat(up.slice(0, -1));
  let L = 0; for (let i = 0; i < h.length; i++) { const a = h[i], b = h[(i + 1) % h.length]; L += Math.hypot(b[0] - a[0], b[1] - a[1]); }
  return L;
}

// Cost of one seam (dimensionless, about 1 for a plain cut straight across a part of bed size)
function seamCost(meas, areaRatio, ctx) {
  let c = 0;
  for (const k of meas) {
    const tort = k.Lh > 0 ? Math.min(3, k.L / k.Lh) : 1;
    c += (k.vis / ctx.scale) * Math.pow(tort, 1.5);
  }
  // Narrow spot bonus: section smaller than its neighbours along the cut direction
  c *= 0.55 + 0.45 * Math.min(1, areaRatio);
  // Every extra loose section is another seam and another set of connectors
  c += 0.25 * Math.max(0, meas.length - 1);
  return c;
}

// Evaluate all candidate cuts of one piece cheaply; returns the best ones sorted by local score
function rankCuts(pc, ctx) {
  const P = pc.P, nV = P.length / 3, nUp = ctx.nUp, cands = [];
  const NOFF = 28;
  for (const n of candidateDirs(pc, ctx)) {
    const t = new Float64Array(nV); let tmin = Infinity, tmax = -Infinity;
    for (let i = 0; i < nV; i++) { const v = P[i * 3] * n[0] + P[i * 3 + 1] * n[1] + P[i * 3 + 2] * n[2]; t[i] = v; if (v < tmin) tmin = v; if (v > tmax) tmax = v; }
    const span = tmax - tmin; if (span < 2 * ctx.minThick) continue;
    const order = Array.from({ length: nV }, (_, i) => i).sort((a, b) => t[a] - t[b]);
    const offs = []; for (let k = 1; k < NOFF; k++) { const o = tmin + (span * k) / NOFF; if (o - tmin >= ctx.minThick && tmax - o >= ctx.minThick) offs.push(o); }
    if (!offs.length) continue;
    // Prefix / suffix support at each offset
    const lo = [], hi = [];
    let s = emptySupport(nUp), j = 0;
    for (const o of offs) { while (j < nV && t[order[j]] < o) { const v = order[j++]; addPoint(s, nUp, P[v * 3], P[v * 3 + 1], P[v * 3 + 2]); } lo.push(fitFromSupport(s, nUp, ctx.lim)); }
    s = emptySupport(nUp); j = nV - 1;
    for (let q = offs.length - 1; q >= 0; q--) { const o = offs[q]; while (j >= 0 && t[order[j]] >= o) { const v = order[j--]; addPoint(s, nUp, P[v * 3], P[v * 3 + 1], P[v * 3 + 2]); } hi[q] = fitFromSupport(s, nUp, ctx.lim); }
    offs.forEach((o, q) => { if (lo[q] && hi[q]) cands.push({ n, off: o, q, est: lo[q].est + hi[q].est, fitBoth: lo[q].fits && hi[q].fits, offs }); });
  }
  if (!cands.length) return [];
  // A cut must not raise the estimate: shaving a sliver off a part that still does not fit only adds a part.
  // Of the rest keep the fewest estimated parts plus one level, then measure their seams.
  const minEst = Math.min(...cands.map((c) => c.est));
  let keep = cands.filter((c) => c.est <= Math.max(minEst, pc.fit.est) && c.est <= minEst + 2);
  // Slice each kept direction once per offset (areas for the narrow-spot test come from the same slices)
  const byDir = new Map();
  for (const c of keep) { const k = c.n.join(','); if (!byDir.has(k)) byDir.set(k, []); byDir.get(k).push(c); }
  for (const list of byDir.values()) {
    const n = list[0].n, basis = basisFromW(n), offs = list[0].offs;
    const local = pc.m.transform(worldToFrame(basis));
    const area = new Float64Array(offs.length).fill(-1);
    const need = new Set(); for (const c of list) { need.add(c.q); if (c.q > 0) need.add(c.q - 1); if (c.q < offs.length - 1) need.add(c.q + 1); }
    const secs = new Map();
    for (const q of need) { const cs = local.slice(offs[q]); area[q] = cs.area(); secs.set(q, cs); }
    for (const c of list) {
      const cs = secs.get(c.q);
      if (!cs || cs.isEmpty()) { c.bad = true; continue; }
      const meas = sectionMeasures(cs, basis, ctx.view);
      const nb = Math.max(c.q > 0 ? area[c.q - 1] : 0, c.q < offs.length - 1 ? area[c.q + 1] : 0, area[c.q]);
      c.seam = seamCost(meas, nb > 0 ? area[c.q] / nb : 1, ctx);
      c.meas = meas.map((k) => ({ area: k.area, cs: k.cs })); c.len = meas.reduce((t, k) => t + k.L, 0);
    }
    for (const cs of secs.values()) cs.delete();
    local.delete();
  }
  keep = keep.filter((c) => !c.bad);
  // Every loose section that cannot hold a connector usually ends up as a small loose piece (or a joint held by
  // glue only), so it costs about as much as an extra part.
  for (const c of keep) {
    let weak = 0;
    for (const k of c.meas) {
      const r = Math.max(ctx.rNeed, 2);
      if (k.area < Math.PI * r * r) { weak++; continue; }
      const sm = k.cs.numVert() > 300 ? k.cs.simplify(0.05) : null;
      const o = (sm || k.cs).offset(-r, 'Round', 2, 12);
      if (o.isEmpty()) weak++;
      o.delete(); if (sm) sm.delete();
    }
    c.weak = weak;
    c.score = c.est + ctx.lambda * c.seam + weak * ctx.weakCost;
  }
  keep.sort((a, b) => a.score - b.score);
  const top = [];
  for (const c of keep) {
    if (top.length >= ctx.branch) break;
    if (top.some((d) => Math.abs(dot(d.n, c.n)) > 0.995 && Math.abs(d.off - c.off) < ctx.minThick)) continue;
    top.push(c);
  }
  for (const c of keep) { for (const k of c.meas || []) k.cs.delete(); c.meas = null; }
  return top.sort((a, b) => a.score - b.score);
}

// Split a coarse piece; returns the new pieces (loose bodies separated, slivers dropped)
function splitPiece(pc, n, off, ctx) {
  const [pos, neg] = pc.m.splitByPlane(n, off);
  const out = [];
  for (const h of [neg, pos]) {
    const pcs = h.decompose(); h.delete();
    for (const x of pcs) { if (x.volume() > 1) out.push(makePiece(x, ctx)); else x.delete(); }
  }
  return out;
}

function stateScore(st, ctx) {
  let s = 0; for (const p of st.pieces) s += p.fit.fits ? 1 : p.fit.est;
  return s + ctx.lambda * st.seam + st.weak * ctx.weakCost;
}

// Search. body: working mesh of the part (Manifold), opts: { bv, margin, tip, view, conn, maxTime, beam }
// Returns up to three plans: { parts, steps: [{ center, vol, normal, offset }], seam, weak, pieces: [{ pos, tri,
// up, yaw }] }
export function planChop(body, opts) {
  const t0 = performance.now();
  const lim = opts.bv.map((v) => Math.max(10, v - (opts.margin || 0)));
  const coarse = simplifyToBudget(body, opts.budget || 40000).m;
  const ownCoarse = coarse !== body;
  const conn = opts.conn && opts.conn.count > 0 ? opts.conn : null;
  const ctx = {
    lim, nUp: opts.tip ? 3 : 1, tip: !!opts.tip,
    view: opts.view ? norm(opts.view) : null,
    scale: Math.min(lim[0], lim[1]) * 3,
    lambda: 0.35, weakCost: 1,
    minThick: Math.max(4, Math.min(...lim) * 0.04),
    rNeed: conn ? (conn.autoSize ? 1.5 : conn.radius) + conn.tol + conn.wall : 0,
    branch: opts.branch || 4,
    totalVol: coarse.volume(),
  };
  const beamW = opts.beam || 4, maxTime = opts.maxTime || 25000, maxParts = opts.maxParts || 64;
  const root = makePiece(coarse, ctx);
  const owned = new Set([root.m]); // every coarse manifold created during the search, freed at the end
  let timedOut = false;
  // One beam search; exclude: first-cut directions to leave out (for alternative plans)
  const runBeam = (exclude, deadline) => {
    const done = [];
    let beam = [{ pieces: [root], steps: [], seam: 0, weak: 0 }];
    while (beam.length) {
      const next = [];
      let late = false;
      for (const st of beam) {
        // Work on the piece that is furthest from fitting
        let wi = -1; st.pieces.forEach((p, i) => { if (!p.fit.fits && (wi < 0 || p.fit.est > st.pieces[wi].fit.est || (p.fit.est === st.pieces[wi].fit.est && p.vol > st.pieces[wi].vol))) wi = i; });
        if (wi < 0) { done.push(st); continue; }
        if (st.pieces.length >= maxParts) continue;
        const pc = st.pieces[wi];
        const tr = performance.now();
        let cuts = rankCuts(pc, { ...ctx, branch: st.steps.length ? ctx.branch : ctx.branch + 2 });
        if (!st.steps.length && exclude.length) cuts = cuts.filter((c) => !exclude.some((e) => Math.abs(dot(e, c.n)) > 0.94));
        if (opts.debug) opts.debug(`depth ${st.steps.length} piece est ${pc.fit.est} size ${pc.fit.size.map((v) => v.toFixed(0))} rank ${Math.round(performance.now() - tr)} ms: ` + cuts.map((c) => `${c.n.map((v) => v.toFixed(2))}@${c.off.toFixed(0)} est ${c.est} seam ${c.seam.toFixed(2)} weak ${c.weak || 0}`).join(' ; '));
        for (const c of cuts) {
          const np = splitPiece(pc, c.n, c.off, ctx);
          if (np.length < 2) { np.forEach((x) => x.m.delete()); continue; }
          np.forEach((x) => owned.add(x.m));
          next.push({
            pieces: st.pieces.slice(0, wi).concat(np, st.pieces.slice(wi + 1)),
            steps: st.steps.concat([{ center: pc.center, vol: pc.vol, normal: c.n, offset: c.off, nPieces: np.length, seamLen: Math.round(c.len || 0) }]),
            seam: st.seam + c.seam, weak: st.weak + (c.weak || 0), parent: st,
          });
        }
        if (performance.now() > deadline) { late = true; break; }
      }
      if (late) { timedOut = true; for (const st of next) if (st.pieces.every((p) => p.fit.fits)) done.push(st); break; }
      // Keep the best states; drop duplicates (same set of pieces reached by a different order of cuts)
      next.sort((x, y) => stateScore(x, ctx) - stateScore(y, ctx));
      const seen = new Set(); beam = [];
      const perParent = new Map();
      for (const st of next) {
        // At most two children per parent, so near-identical variants of one cut do not fill the beam
        const k = perParent.get(st.parent) || 0; if (k >= 2) continue;
        const sig = st.pieces.map((p) => p.center.map((v) => Math.round(v)).join(',') + ':' + Math.round(p.vol / 100)).sort().join('|');
        if (seen.has(sig)) continue; seen.add(sig); beam.push(st); perParent.set(st.parent, k + 1);
        if (beamW <= beam.length) break;
      }
      if (done.length >= 3 * beamW) break;
    }
    return done.sort((x, y) => stateScore(x, ctx) - stateScore(y, ctx));
  };
  // Best plan first; then up to two alternatives that start with a different cut direction, as long as they need
  // at most two parts more
  const all = [], firsts = [];
  for (let round = 0; round < 3; round++) {
    const left = maxTime - (performance.now() - t0);
    if (round && left < 2000) break;
    const done = runBeam(firsts, performance.now() + (round ? left / (3 - round) : maxTime * 0.6));
    if (!done.length) { if (round) continue; break; }
    all.push(...done);
    firsts.push(done[0].steps[0].normal);
  }
  all.sort((x, y) => stateScore(x, ctx) - stateScore(y, ctx));
  const plans = [];
  // Two plans count as the same when their cuts match pairwise (same direction, offset within 20 mm)
  const same = (a, b) => a.length === b.length && a.every((x) => b.some((y) => Math.abs(dot(x.normal, y.normal)) > 0.99 && Math.abs(x.offset * Math.sign(dot(x.normal, y.normal)) - y.offset) < 20));
  const bestParts = all.length ? all[0].pieces.length : 0;
  // Prefer plans whose first cut differs from the plans already taken, then fill up with the rest
  const order = [...all.filter((st, i) => all.findIndex((o) => Math.abs(dot(o.steps[0].normal, st.steps[0].normal)) > 0.94) === i), ...all];
  for (const st of order) {
    if (st.pieces.length > bestParts + 2) continue;
    if (plans.some((p) => p.parts === st.pieces.length && same(p.steps, st.steps))) continue;
    plans.push({
      parts: st.pieces.length, seam: +st.seam.toFixed(3), seamLen: st.steps.reduce((t, x) => t + x.seamLen, 0), weak: st.weak, score: +stateScore(st, ctx).toFixed(3),
      steps: st.steps,
      pieces: st.pieces.map((p) => { const a = p.m.getMesh(); const np = a.numProp, vp = a.vertProperties, pos = new Float32Array((vp.length / np) * 3); for (let i = 0, j = 0; i < vp.length; i += np, j += 3) { pos[j] = vp[i]; pos[j + 1] = vp[i + 1]; pos[j + 2] = vp[i + 2]; } return { pos, tri: a.triVerts.slice(), up: p.fit.up, yaw: p.fit.yaw, fits: p.fit.fits }; }),
    });
    if (plans.length >= 3) break;
  }
  plans.sort((x, y) => x.score - y.score);
  for (const m of owned) if (m !== body) m.delete();
  if (ownCoarse && !owned.has(coarse)) coarse.delete();
  return { plans, ms: Math.round(performance.now() - t0), timedOut };
}

// Connector positions on every loose section of a plane cut. Each section gets its own pins (at least one, the
// configured count on large sections), sized automatically per section when enabled. Instead of a boolean test
// per candidate, a connector counts as fully inside when its clearance circle lies inside the body's cross-section
// at every 1.5 mm along its length: cheap slices instead of hundreds of booleans on a large mesh.
// Returns groups [{ o, pins }] with one connector size per group.
function sectionPins(body, normal, offset, conn, avoid) {
  const basis = basisFromW(normal);
  const origin = [normal[0] * offset, normal[1] * offset, normal[2] * offset];
  const local = body.transform(worldToFrame(basis, origin));
  const sec = local.slice(0);
  const comps = sec.decompose(); sec.delete();
  const maxA = Math.max(0, ...comps.map((c) => c.area()));
  const slices = new Map(), inner = new Map();
  const sliceAt = (z) => { const k = z.toFixed(2); if (!slices.has(k)) slices.set(k, local.slice(z)); return slices.get(k); };
  const innerAt = (z, r) => { const k = z.toFixed(2) + '|' + r.toFixed(3); if (!inner.has(k)) { const c = sliceAt(z); const sm = c.numVert() > 400 ? c.simplify(0.02) : null; const o = (sm || c).offset(-r, 'Round', 2, 24); if (sm) sm.delete(); inner.set(k, o.toPolygons()); o.delete(); } return inner.get(k); };
  const groups = new Map();
  for (const c of comps) {
    const area = c.area();
    let o = { ...conn, count: area >= maxA * 0.5 ? conn.count : 1 };
    if (o.autoSize) o = autoConnDims(o, sectionInRadius(c));
    const clear = o.radius + o.tol + o.wall;
    const span = o.mode === 'magnet' ? 2 * (o.length + 2 * o.tol) : o.mode === 'peg' || o.mode === 'square' ? o.length + o.depthExtra : o.length + 2 * o.depthExtra;
    const half = span / 2 + o.wall;
    // Candidates on a grid inside the section, kept clear of the outline
    const sm = c.numVert() > 400 ? c.simplify(0.02) : null;
    const ci = (sm || c).offset(-clear, 'Round', 2, 24); if (sm) sm.delete();
    const polys = ci.toPolygons(); const bb = c.bounds(); ci.delete(); c.delete();
    if (!polys.length) continue;
    const sx = bb.max[0] - bb.min[0], sy = bb.max[1] - bb.min[1];
    const step = Math.max(Math.max(sx, sy) / 14, o.radius);
    const levels = []; const nL = Math.max(2, Math.ceil((2 * half) / 1.5)); for (let i = 0; i <= nL; i++) levels.push(-half + (2 * half * i) / nL);
    const cands = [];
    for (let x = bb.min[0] + step / 2; x < bb.max[0]; x += step)
      for (let y = bb.min[1] + step / 2; y < bb.max[1]; y += step) {
        if (!inPolys([x, y], polys)) continue;
        const w = [0, 1, 2].map((k) => basis.u[k] * x + basis.v[k] * y + origin[k]);
        if (avoid && avoid.length) {
          const z = pinZone({ p: w, axis: normal }, o);
          if (avoid.some((q) => q.min.every((v, k) => v < z.max[k]) && q.max.every((v, k) => v > z.min[k]))) continue;
        }
        if (levels.every((z) => inPolys([x, y], innerAt(z, clear)))) cands.push({ p: w });
      }
    const picked = pickSpreadExt(cands, o.count, o.minSpacing);
    if (!picked.length) continue;
    const key = o.radius + '|' + o.length;
    if (!groups.has(key)) groups.set(key, { o, pins: [] });
    groups.get(key).pins.push(...picked.map((q) => ({ p: q.p, axis: normal })));
  }
  for (const v of slices.values()) v.delete();
  local.delete();
  return [...groups.values()];
}
function inPolys(pt, polys) {
  let inside = false;
  for (const poly of polys) for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
    if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// Exclusion box around a placed connector (same rule as the plane cut)
function pinZone(pin, o) {
  const span = o.mode === 'magnet' ? 2 * (o.length + 2 * o.tol) : o.mode === 'peg' || o.mode === 'square' ? o.length + o.depthExtra : o.length + 2 * o.depthExtra;
  const h = span / 2 + o.wall, R = o.radius + o.tol + o.wall, min = [], max = [];
  for (let k = 0; k < 3; k++) { const e = Math.abs(pin.axis[k]) * h + Math.sqrt(Math.max(0, 1 - pin.axis[k] * pin.axis[k])) * R; min.push(pin.p[k] - e); max.push(pin.p[k] + e); }
  return { min, max };
}

// Replay a plan on the full-resolution part with connectors. steps from planChop.
export function executeChop(body, steps, conn, onStep) {
  let pieces = [{ m: body, own: false }];
  const zones = [], sizes = new Map();
  let dowels = 0, clash = 0, missing = 0;
  const center = (m) => { const b = bbox(m); return [0, 1, 2].map((k) => (b.min[k] + b.max[k]) / 2); };
  steps.forEach((st, si) => {
    if (onStep) onStep(si, steps.length);
    // The piece this step cuts: closest centre (and similar volume) among the current pieces
    let bi = -1, bd = Infinity;
    pieces.forEach((p, i) => { const c = center(p.m); const d = Math.hypot(c[0] - st.center[0], c[1] - st.center[1], c[2] - st.center[2]) * (1 + Math.abs(Math.log(Math.max(1e-6, p.m.volume()) / Math.max(1e-6, st.vol)))); if (d < bd) { bd = d; bi = i; } });
    if (bi < 0) return;
    const pc = pieces[bi];
    const [pos, neg] = pc.m.splitByPlane(st.normal, st.offset);
    if (pos.isEmpty() || neg.isEmpty()) { pos.delete(); neg.delete(); return; }
    let A = neg, B = pos;
    if (conn && conn.count > 0) {
      const near = zones.filter((z) => { const b = bbox(pc.m); return z.max.every((v, k) => v >= b.min[k]) && z.min.every((v, k) => v <= b.max[k]); });
      const groups = sectionPins(pc.m, st.normal, st.offset, conn, near);
      if (!groups.length) missing++;
      for (const g of groups) {
        const r = applyConnectorsExt(A, B, g.pins, g.o);
        A = r.A; B = r.B; clash += r.clashes || 0;
        for (const pin of g.pins) zones.push(pinZone(pin, g.o));
        if (g.o.mode === 'dowel') {
          dowels += g.pins.length;
          const k = g.o.radius + '|' + g.o.length, e = sizes.get(k);
          if (e) { e.count += g.pins.length; if (r.dowel) r.dowel.delete(); } else sizes.set(k, { radius: g.o.radius, length: g.o.length, count: g.pins.length, m: r.dowel });
        } else if (r.dowel) r.dowel.delete();
      }
    }
    if (pc.own) pc.m.delete();
    const add = [];
    for (const h of [A, B]) {
      const pcs = h.decompose(); h.delete();
      for (const x of pcs) { if (x.volume() > 1) add.push({ m: x, own: true }); else x.delete(); }
    }
    pieces = pieces.slice(0, bi).concat(add, pieces.slice(bi + 1));
  });
  const parts = pieces.map((p) => p.m);
  const dowelList = [...sizes.values()].sort((a, b) => b.radius - a.radius);
  return { parts, dowel: null, dowelList, dowelCount: dowels, cuts: steps.length, missing, clash };
}

// Convex hull of the vertices projected onto the plate (x, y), as a flat array [x0, y0, x1, y1, ...]. Points inside
// the octagon of extreme points are dropped first, so this stays fast on large meshes.
export function hullXY(pos) {
  const n = pos.length / 3; if (!n) return new Float64Array(0);
  const ex = new Array(8).fill(0), dirs = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
  const best = new Float64Array(8).fill(-Infinity);
  for (let i = 0; i < n; i++) { const x = pos[i * 3], y = pos[i * 3 + 1]; for (let k = 0; k < 8; k++) { const v = x * dirs[k][0] + y * dirs[k][1]; if (v > best[k]) { best[k] = v; ex[k] = i; } } }
  const oct = ex.map((i) => [pos[i * 3], pos[i * 3 + 1]]);
  const inside = (x, y) => { for (let k = 0; k < 8; k++) { const a = oct[k], b = oct[(k + 1) % 8]; if ((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]) <= 0) return false; } return true; };
  const pts = [];
  for (let i = 0; i < n; i++) { const x = pos[i * 3], y = pos[i * 3 + 1]; if (!inside(x, y)) pts.push([x, y]); }
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const q of pts) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (let i = pts.length - 1; i >= 0; i--) { const q = pts[i]; while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  const h = lo.slice(0, -1).concat(up.slice(0, -1));
  const out = new Float64Array(h.length * 2); h.forEach((q, i) => { out[i * 2] = q[0]; out[i * 2 + 1] = q[1]; });
  return out;
}

// Footprint orientation of a part for the plate: yaw (rad) about z that makes it fit the bed. hull: from hullXY.
// Rotating the part by yaw (counter-clockwise seen from above) gives the footprint size. Keeps the original
// orientation whenever it already fits. Returns { yaw, fits, size: [x, y] }.
export function plateYaw(hull, bed) {
  const s = emptySupport(1);
  for (let i = 0; i < hull.length; i += 2) addPoint(s, 1, hull[i], hull[i + 1], 0);
  const ex0 = s[3] - s[2], ey0 = s[3 + ANG] - s[2 + ANG];
  if (ex0 <= bed[0] && ey0 <= bed[1]) return { yaw: 0, fits: true, size: [ex0, ey0] };
  const f = fitFromSupport(s, 1, [bed[0], bed[1], Infinity]);
  // Fine search around the best 2 degree step
  let best = { yaw: f.yaw, size: [f.size[0], f.size[1]] };
  const ext = (a) => { const c = Math.cos(a), sn = Math.sin(a); let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity; for (let i = 0; i < hull.length; i += 2) { const x = hull[i] * c + hull[i + 1] * sn, y = -hull[i] * sn + hull[i + 1] * c; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } return [x1 - x0, y1 - y0]; };
  const over = (z) => Math.max(0, z[0] - bed[0]) + Math.max(0, z[1] - bed[1]);
  for (let d = -1; d <= 1.001; d += 0.25) { const a = f.yaw + (d * Math.PI) / 180, z = ext(a); if (over(z) < over(best.size) - 1e-9) best = { yaw: a, size: z }; }
  // ext(a) measures along (cos a, sin a), i.e. the part turned by -a
  return { yaw: -best.yaw, fits: over(best.size) <= 1e-9, size: best.size };
}
