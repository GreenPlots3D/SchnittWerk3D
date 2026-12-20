// Writes a test model for the regression suite into a folder, together with a config file that uses it, so the
// geometry checks can run where the private test models are not available (CI).
// Usage: node tests/ci-model.mjs <folder>   then   npm test -- --config <folder>/modelle.json
// The shape is the built-in example figure (src/ui/load.js, loadDemo), meshed at a finer resolution: body, head,
// arms, legs, a sword with a sharp crease at the fist and a round base.
import fs from 'node:fs';
import path from 'node:path';
import Module from 'manifold-3d';

const dir = path.resolve(process.argv[2] || 'ci-models');
fs.mkdirSync(dir, { recursive: true });

const len = (x, y, z) => Math.hypot(x, y, z);
const sphere = (p, c, r) => r - len(p[0] - c[0], p[1] - c[1], p[2] - c[2]);
const ell = (p, c, r) => { const q = [(p[0] - c[0]) / r[0], (p[1] - c[1]) / r[1], (p[2] - c[2]) / r[2]]; return (1 - len(...q)) * Math.min(...r); };
const capsule = (p, a, b, r) => { const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], ap = [p[0] - a[0], p[1] - a[1], p[2] - a[2]]; let t = (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / (ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2); t = Math.max(0, Math.min(1, t)); return r - len(ap[0] - ab[0] * t, ap[1] - ab[1] * t, ap[2] - ab[2] * t); };
const smax = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.max(a, b) + h * h * k * 0.25; };
const sdf = (p) => {
  let d = ell(p, [0, 0, 95], [34, 22, 45]);
  d = smax(d, sphere(p, [0, 0, 162], 24), 6);
  d = smax(d, capsule(p, [0, 0, 130], [0, 0, 145], 11), 8);
  d = smax(d, capsule(p, [-30, 0, 125], [-48, -10, 80], 10), 6);
  d = smax(d, capsule(p, [30, 0, 125], [42, -18, 85], 10), 6);
  d = smax(d, sphere(p, [42, -20, 80], 12), 4);
  d = smax(d, capsule(p, [-14, 0, 60], [-16, 0, 12], 13), 6);
  d = smax(d, capsule(p, [14, 0, 60], [16, 0, 12], 13), 6);
  d = Math.max(d, Math.min(8 - Math.abs(p[1] + 22), 3 - Math.abs(p[0] - 42), 150 - p[2], p[2] - 15));
  d = Math.max(d, Math.min(45 - len(p[0], p[1], 0), 10 - p[2], p[2]));
  return d;
};

const W = await Module(); W.setup();
const m = W.Manifold.levelSet(sdf, { min: [-60, -50, -1], max: [60, 50, 190] }, 0.8);
const mesh = m.getMesh();
const nT = mesh.triVerts.length / 3, np = mesh.numProp, P = mesh.vertProperties;
const buf = Buffer.alloc(84 + nT * 50);
buf.writeUInt32LE(nT, 80);
for (let t = 0; t < nT; t++) {
  const o = 84 + t * 50 + 12;
  for (let k = 0; k < 3; k++) { const v = mesh.triVerts[t * 3 + k] * np; for (let j = 0; j < 3; j++) buf.writeFloatLE(P[v + j], o + (k * 3 + j) * 4); }
}
fs.writeFileSync(path.join(dir, 'figure.stl'), buf);
fs.writeFileSync(path.join(dir, 'modelle.json'), JSON.stringify({ ordner: dir, modelle: [{ name: 'Figure', datei: 'figure.stl', schnitthoehe: 0.5 }] }, null, 2) + '\n');
console.log(`${nT} triangles -> ${path.join(dir, 'figure.stl')}`);
