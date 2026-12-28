// Stub on a narrow brush line: a line a few millimetres wide must still get a stub, with the plain outline and
// with the smoothed one (the smoothing radius used to remove the whole stub area). Synthetic model, runs anywhere.
// Usage: node tests/narrow-stub.mjs
import Module from 'manifold-3d';
import * as C from '../src/core.js';
import * as R from '../src/region.js';
const W = await Module(); W.setup(); C.initCore(W); R.initRegion(W);
let bad = 0;
const check = (ok, msg) => { console.log((ok ? '  ok  ' : '  FEHLER  ') + msg); if (!ok) bad++; };
const Z0 = 40, RAD = 40;
const sphere = W.Manifold.sphere(RAD, 128).translate([0, 0, Z0]), m = sphere.refineToLength(0.7), g = m.getMesh();
const n = g.vertProperties.length / g.numProp, pos = new Float32Array(n * 3);
for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) pos[i * 3 + k] = g.vertProperties[i * g.numProp + k];
const body = { pos, tri: g.triVerts }, vol0 = R.manifoldFromMesh(body).volume();
const T = R.buildTopo(R.manifoldFromMesh(body));
function strip(half, len) {
  const lab = new Uint8Array(T.nT);
  for (let f = 0; f < T.nT; f++) { let x = 0, y = 0, z = 0; for (let k = 0; k < 3; k++) { const v = T.tri[f * 3 + k]; x += T.pos[v * 3] / 3; y += T.pos[v * 3 + 1] / 3; z += T.pos[v * 3 + 2] / 3; } if (z - Z0 > 30 && Math.abs(y) < half && Math.abs(x) < len / 2) lab[f] = 1; }
  return lab;
}
// shape 'round' with a set width and height is the round stub of 2 x 2 mm (a circle) from the stub panel
for (const [shape, half, expectStub, rw] of [['line', 1.6, true, 0], ['smooth', 1.6, true, 0], ['smooth', 2.5, true, 0], ['smooth', 0.7, false, 0], ['round', 1.5, true, 2], ['round', 1.6, true, 2], ['round', 2.5, true, 2]]) {
  const lab = strip(half, 30), plan = R.planRegionCutSafe(T, lab, { smoothLine: 14, maxMove: 1.0, face: 'plane', depth: 3, angle: 5, size: 90, shape, rectW: rw, rectH: rw });
  const S = plan.caps[0].flush, tag = `${shape}${rw ? ' ' + rw + 'x' + rw : ''}, Linie ${2 * half} mm breit`;
  check(!!S && S.tooSmall === !expectStub, `${tag}: Stummel ${expectStub ? 'wird geplant' : 'zu klein (erwartet)'}`);
  const r = R.executeRegionCut(body, T, plan, plan.caps.map(() => ({ type: 'flat', tol: 0.2, stub: true })), null);
  const vols = r.parts.map((p) => { const mg = p.getMesh(), k = mg.vertProperties.length / mg.numProp, ps = new Float32Array(k * 3); for (let i = 0; i < k; i++) for (let j = 0; j < 3; j++) ps[i * 3 + j] = mg.vertProperties[i * mg.numProp + j]; const M = R.manifoldFromMesh({ pos: ps, tri: mg.triVerts }); return { v: M.volume(), b: M.decompose().length }; });
  if (expectStub) check(vols.every((q) => q.b === 1), `${tag}: jedes Teil ein Körper`);
  const stubNote = r.notes.some((s) => /too small|could not be created|zu klein/.test(s));
  check(stubNote === !expectStub, `${tag}: Schnitt ${expectStub ? 'ohne' : 'mit'} Stummel-Hinweis`);
  if (rw && S.place) check(S.place.w <= rw + 1e-6 && S.place.w >= 1, `${tag}: Stummel Ø ${S.place.w.toFixed(2)} mm (verlangt ${rw}${S.rectLimited ? ', verkleinert' : ''})`);
  if (expectStub) check(Math.abs(vols[0].v + vols[1].v - vol0) < 40, `${tag}: Volumen erhalten (Spiel eingerechnet)`);
}
console.log(bad ? `\n${bad} Fehler` : '\nalles ok');
process.exit(bad ? 1 : 0);
