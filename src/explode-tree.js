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
