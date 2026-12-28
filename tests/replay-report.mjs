// Schnittwerk 3D - replay of an error report (local only; the model is never part of the repository)
// Reads the text of a report ("Fehler melden"), cuts the same model again with the lines from its data block,
// measures how far the cut edge runs from the drawn lines and draws a picture from the reported camera.
// Usage: node tests/replay-report.mjs <report.txt|data.json> <model.stl> [--height mm] [--lo 100000] [--out bild.png]
// Supports cuts made with the path tool and the lasso (lines). Magic wand and brush cuts are not replayed.
import fs from 'node:fs';
import zlib from 'node:zlib';
import * as L from './real/lib.mjs';
import * as R from '../src/region.js';
import * as C from '../src/core.js';
import { measureCut, sampleLine } from '../src/cutcheck.js';
import { startWorker } from './real/worker-host.mjs';

const args = process.argv.slice(2), pos = args.filter((a, i) => !a.startsWith('--') && !(i && args[i - 1].startsWith('--')));
const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
if (pos.length < 2) { console.log('Usage: node tests/replay-report.mjs <report.txt|data.json> <model.stl> [--height mm] [--lo 100000] [--out image.png]'); process.exit(2); }
const raw = fs.readFileSync(pos[0], 'utf8'), m = /--- [^\n]*---\n(.+)$/s.exec(raw);
const D = JSON.parse(m ? m[1] : raw), cut = D.cut;
if (!cut || !cut.ops) { console.log('No cut with lines in this report.'); process.exit(1); }
const lines = cut.ops.filter((o) => o.k === 'path' || o.k === 'lasso');
if (lines.length !== cut.ops.length) console.log(`Note: ${cut.ops.length - lines.length} operation(s) of the magic wand or brush are not replayed; the replay may differ.`);
const height = Number(opt('--height', cut.size && cut.size[2] ? cut.size[2] : 0));
if (!height) { console.log('Model height unknown: give --height <mm>.'); process.exit(1); }

// working mesh like the app: made on the model as it was loaded, then scaled
const M0 = L.loadModel(pos[1], 0), hi = (() => { const b = C.bbox(M0.hi), k = height / (b.max[2] - b.min[2]); return M0.hi.scale([k, k, k]); })();
const lo = C.simplifyToBudget(hi, Number(opt('--lo', 400000))).m;
const a = L.arrays(lo), T = R.buildTopo({ numProp: 3, vertProperties: a.pos, triVerts: a.tri }), nV = T.pos.length / 3;
const near = (p) => { let best = -1, bd = Infinity; for (let v = 0; v < nV; v++) { const d = (T.pos[v * 3] - p[0]) ** 2 + (T.pos[v * 3 + 1] - p[1]) ** 2 + (T.pos[v * 3 + 2] - p[2]) ** 2; if (d < bd) { bd = d; best = v; } } return best; };
const loops = lines.map((o) => { const vs = o.pts.map(near), n = vs.length, lp = [], st = o.k === 'path' && o.nrm && o.nrm.length === n; for (let i = 0; i < n; i++) { const s = R.lassoPath(T, [vs[i], vs[(i + 1) % n]], false, null, !!o.free, st ? [o.nrm[i]] : false)[0]; for (let k = 0; k < s.length - 1; k++) lp.push(s[k]); } return lp; });
// the side of the first line is the selection; lines that border it too (a band) are taken between all of them
const single = R.regionFromLoop(T, loops[0]);
const side = single || R.regionFromLoop(T, loops[0], null, loops.slice(1));
if (!side) { console.log('The lines do not divide the surface; nothing to replay.'); process.exit(1); }
const faces = (lab) => { const f = []; for (let i = 0; i < T.nT; i++) if (lab[i]) f.push(i); return Int32Array.from(f); };
const lassos = lines.map((o, i) => ({ faces: i === 0 ? faces(side) : new Int32Array(0), pts: o.pts, line: loops[i].map((v) => [T.pos[v * 3], T.pos[v * 3 + 1], T.pos[v * 3 + 2]]), op: i === 0 ? 'add' : o.op, tube: T.refLen * 3, free: !!o.free, straight: o.k === 'path' ? o.nrm : false, grp: i === 0 || !single ? 0 : -1 }));
const J = cut.job || {};
const job = { job: 'cut', kind: 'region', lo: a, hi: L.arrays(hi), lab: Uint8Array.from(side), refH: T.refH || 0, band: T.refLen * 2.5, follow: J.follow || 0.6, onlyLasso: true, refine: true, openR: T.refLen * 1.5, brushExact: true, lassos, brushes: [], wandLab: null, cutBefore: false, caps: (J.caps || []).map((c) => ({ center: c.at, opt: c.opt })), line: J.line || { smoothLine: 14, maxMove: 1, flush: false }, plan: null, maxTri: 400000, needLo: true, loInWorker: true };
const wk = await startWorker(); const t0 = performance.now(); const res = await wk.call(job); wk.stop();
console.log(`${res.parts.length} parts in ${((performance.now() - t0) / 1000).toFixed(1)} s, lines on the original: ${res.info.lineMode || '-'}`);
const dev = measureCut(res.parts.map((p) => p.hi), lassos);
if (dev) { dev.lines.forEach((l, i) => console.log(`line ${i + 1} (${lines[i].op}): cut edge from line up to ${l.max >= dev.cap ? '>=' + dev.cap : l.max} mm at ${l.at.join(', ')}`)); console.log(`cut edge away from all lines: ${dev.far} points over ${dev.stray} mm, worst ${dev.strayMax >= dev.cap ? '>=' + dev.cap : dev.strayMax} mm at ${dev.strayAt && dev.strayAt.join(', ')}`); }
if (cut.dev) console.log('as reported:', JSON.stringify(cut.dev));

// ---- Picture from the reported camera: flat shaded triangles, parts in colours, lines in blue -----------------------
const out = opt('--out', null), cam = cut.cam || (D.open && D.open.cam);
if (out && cam) {
  const W = 1200, H = 800, f = cam.dir, fl = Math.hypot(...f), fw = f.map((v) => v / fl), up = [0, 0, 1];
  const cr = (u, v) => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  let r = cr(fw, up); const rl = Math.hypot(...r) || 1; r = r.map((v) => v / rl); const u = cr(r, fw), s = (H / 2) / Math.tan((cam.fov * Math.PI) / 360);
  const rgb = new Uint8Array(W * H * 3).fill(24), zb = new Float32Array(W * H).fill(Infinity);
  const proj = (p) => { const d = [p[0] - cam.pos[0], p[1] - cam.pos[1], p[2] - cam.pos[2]], z = d[0] * fw[0] + d[1] * fw[1] + d[2] * fw[2]; return [W / 2 + (s * (d[0] * r[0] + d[1] * r[1] + d[2] * r[2])) / z, H / 2 - (s * (d[0] * u[0] + d[1] * u[1] + d[2] * u[2])) / z, z]; };
  const cols = [[190, 195, 205], [240, 150, 50], [90, 190, 120], [200, 90, 170]];
  res.parts.forEach((part, pi) => {
    const P = part.hi.pos, tri = part.hi.tri, col = cols[pi % cols.length];
    for (let t = 0; t < tri.length; t += 3) {
      const A = [0, 1, 2].map((k) => [P[tri[t + k] * 3], P[tri[t + k] * 3 + 1], P[tri[t + k] * 3 + 2]]), e1 = [A[1][0] - A[0][0], A[1][1] - A[0][1], A[1][2] - A[0][2]], e2 = [A[2][0] - A[0][0], A[2][1] - A[0][1], A[2][2] - A[0][2]], n = cr(e1, e2), nl = Math.hypot(...n) || 1;
      const sh = 0.3 + 0.7 * Math.abs((n[0] * fw[0] + n[1] * fw[1] + n[2] * fw[2]) / nl), q = A.map(proj);
      if (q.some((x) => x[2] < 1)) continue;
      const x0 = Math.max(0, Math.floor(Math.min(q[0][0], q[1][0], q[2][0]))), x1 = Math.min(W - 1, Math.ceil(Math.max(q[0][0], q[1][0], q[2][0]))), y0 = Math.max(0, Math.floor(Math.min(q[0][1], q[1][1], q[2][1]))), y1 = Math.min(H - 1, Math.ceil(Math.max(q[0][1], q[1][1], q[2][1])));
      if (x1 < 0 || y1 < 0 || x0 >= W || y0 >= H) continue;
      const den = (q[1][1] - q[2][1]) * (q[0][0] - q[2][0]) + (q[2][0] - q[1][0]) * (q[0][1] - q[2][1]); if (Math.abs(den) < 1e-9) continue;
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const l0 = ((q[1][1] - q[2][1]) * (x + 0.5 - q[2][0]) + (q[2][0] - q[1][0]) * (y + 0.5 - q[2][1])) / den, l1 = ((q[2][1] - q[0][1]) * (x + 0.5 - q[2][0]) + (q[0][0] - q[2][0]) * (y + 0.5 - q[2][1])) / den, l2 = 1 - l0 - l1;
        if (l0 < 0 || l1 < 0 || l2 < 0) continue;
        const z = l0 * q[0][2] + l1 * q[1][2] + l2 * q[2][2], i = y * W + x; if (z >= zb[i]) continue; zb[i] = z;
        rgb[i * 3] = col[0] * sh; rgb[i * 3 + 1] = col[1] * sh; rgb[i * 3 + 2] = col[2] * sh;
      }
    }
  });
  for (const l of lassos) for (const p of sampleLine(l, 1.5)) { const q = proj(p); for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const x = Math.round(q[0]) + dx, y = Math.round(q[1]) + dy; if (x >= 0 && y >= 0 && x < W && y < H && q[2] < zb[y * W + x] + 3) { const i = y * W + x; rgb[i * 3] = 40; rgb[i * 3 + 1] = 120; rgb[i * 3 + 2] = 255; } } }
  const raw2 = Buffer.alloc((W * 3 + 1) * H); for (let y = 0; y < H; y++) { raw2[y * (W * 3 + 1)] = 0; Buffer.from(rgb.buffer, y * W * 3, W * 3).copy(raw2, y * (W * 3 + 1) + 1); }
  const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (t, d) => { const len = Buffer.alloc(4); len.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]), c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 2;
  fs.writeFileSync(out, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw2, { level: 1 })), chunk('IEND', Buffer.alloc(0))]));
  console.log('picture:', out);
}
process.exit(0);
