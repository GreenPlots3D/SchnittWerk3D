// Explosion root: the part that stays where it is while everything else moves relative to it.
// The lowest of the large parts (a base plate or the feet), else the largest. A fixed choice by position keeps the
// figure from shifting when a cut makes another part the largest.
// parts: [{ min:[x,y,z], vol }]
export function pickRoot(parts) {
  const vmax = Math.max(...parts.map((p) => p.vol));
  let best = -1;
  parts.forEach((p, i) => { if (p.vol >= 0.2 * vmax && (best < 0 || p.min[2] < parts[best].min[2] - 1e-6)) best = i; });
  return best;
}

// A part held at several places (an egg between an arm, a base and a jacket) has to leave in a direction that is free
// at every one of them. Each neighbour's face gives the directions that part may take to come off it (the cap's pull
// direction, away from the neighbour); the best direction is the one that keeps the largest clearance to the most
// limiting neighbour. The step along the seam to its parent stays when it is clear enough already, so a part with a
// single neighbour, or one that is held fine, keeps its direction. Parts on a stub keep the stub axis.
export function freeDirections(n, edges, parent, own, parts, snap) {
  const unit = (v) => { const l = Math.hypot(...v) || 1; return v.map((x) => x / l); };
  const below = (j, a) => { for (let k = a; k >= 0 && k < n; k = parent[k]) if (k === j) return true; return false; };
  const SAMPLES = []; { const K = 160, ga = Math.PI * (3 - Math.sqrt(5)); for (let i = 0; i < K; i++) { const z = 1 - (2 * i + 1) / K, r = Math.sqrt(1 - z * z); SAMPLES.push([r * Math.cos(i * ga), r * Math.sin(i * ga), z]); } }
  for (let j = 0; j < n; j++) {
    if (parent[j] < 0 || !own[j] || own[j].plug || parts[j].dirMode) continue;
    // every face of the part towards a neighbour that does not hang on it: a part can be held by several faces of
    // the same neighbour as well (an egg against an arm, a jacket and a base that are one part)
    const faces = [];
    for (const q of edges) {
      if (q.j !== j || q.i === j || below(j, q.i) || q.bad) continue;
      const v = q.n(); if (!(v && v.every(Number.isFinite) && Math.hypot(...v) > 1e-6)) continue;
      faces.push({ area: q.area, v: unit(v), plug: !!v.plug });
    }
    // a part that sits on a stub at any of its faces keeps the stub axis
    if (faces.length < 2 || faces.some((w) => w.plug)) continue;
    const big = Math.max(...faces.map((w) => w.area)), lim = faces.filter((w) => w.area >= 0.05 * big).map((w) => w.v);
    if (lim.length < 2) continue;
    const clear = (d) => Math.min(...lim.map((v) => d[0] * v[0] + d[1] * v[1] + d[2] * v[2]));
    const cur = unit(own[j]);
    if (clear(cur) >= -0.1) continue;
    let best = cur, bs = -Infinity;
    const sum = [0, 1, 2].map((k) => lim.reduce((t, v) => t + v[k], 0)), cands = Math.hypot(...sum) > 0.2 ? [...lim, unit(sum), ...SAMPLES] : [...lim, ...SAMPLES];
    for (const d of cands) { const s = clear(d) + 0.05 * (d[0] * cur[0] + d[1] * cur[1] + d[2] * cur[2]); if (s > bs) { bs = s; best = d; } }
    // Faces that pull in opposite ways (the stub of a pupil running through an eye into the head) leave no clear
    // direction; a compromise across them would be arbitrary, so the part keeps the direction it has
    if (clear(best) < 0.1) continue;
    if (snap) { const sn = snap(best); if (sn !== best && clear(sn) >= clear(best) - 0.05) best = sn; }
    own[j] = best;
  }
}
