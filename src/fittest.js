// Fit-test print: for each connector type, three block pairs with clearance -0.1 / configured / +0.1 mm.
// Built with exactly the same code that creates connectors during a cut (C.applyJoint, and the tapered pin as in
// region.executeRegionCut), so the test shows how real parts will fit. Each block has its type and clearance
// engraved on the front (e.g. "K 0,25"); the pin side and the hole side sit next to each other. The hole side is
// flipped (cut face up) so the hole prints without supports.

import { lang, tl } from './i18n.js';

// Letters of the embossed labels follow the interface language (German: Stummel, Zapfen, Dübel, Kugel, Rotation;
// English: stub, pin, dowel, ball, pivot)
const LETTER = lang === 'en' ? { plug: 'S', peg: 'P', dowel: 'D', ball: 'B', swivel: 'V' } : { plug: 'S', peg: 'Z', dowel: 'D', ball: 'K', swivel: 'R' };
export const FIT_NAMES = { plug: tl('Steckzapfen'), peg: tl('Zapfen'), dowel: tl('Dübel'), ball: tl('Kugelgelenk'), swivel: tl('Drehzapfen') };

function fmtMM(v) { const s = (Math.round(v * 100) / 100).toFixed(2).replace(/0$/, ''); return lang === 'en' ? s : s.replace('.', ','); }

// spec: { types: [{ mode, radius, length, tol, height, taper }], wall, step (0.1), plugR (5) }
// textCS(str, capHeight) -> W.CrossSection, centred on 0
export function buildFitTest(W, C, textCS, spec) {
  const wall = spec.wall ?? 1.2, step = spec.step ?? 0.1, out = [], notes = [];
  const gap = 5, rowGap = 8;
  let y0 = 0;
  const engrave = (m, label, xC, yFront, zC) => {
    const cs = textCS(label, 3);
    const ex = cs.extrude(0.6 + 1); cs.delete();
    // Text axes: z = outward (-y), x = +x, up = +z
    const t0 = ex.translate([0, 0, -0.6]); ex.delete();
    const t = t0.transform([1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, xC, yFront, zC, 1]); t0.delete();
    const r = m.subtract(t); m.delete(); t.delete();
    return r;
  };
  for (const ty of spec.types) {
    const t0 = ty.tol, tols = [Math.max(0, t0 - step), t0, t0 + step].filter((v, i, a) => a.indexOf(v) === i);
    const r = ty.mode === 'plug' ? (spec.plugR ?? 5) : ty.radius;
    // Space needed per type (largest hole radius at the cut face) and heights of the two blocks
    const tmax = t0 + step;
    let rHole, hA, hB;
    if (ty.mode === 'plug') { rHole = r + tmax; hA = 8; hB = ty.height + tmax + wall + 1; }
    else if (ty.mode === 'ball') { const c = Math.max(ty.length, r * 1.2); rHole = 0.8 * r + (c + 1 + tmax) * 0.35; hA = 8; hB = C.jointReach({ ...ty, tol: tmax }) + wall + 1; }
    else if (ty.mode === 'swivel') { rHole = r + Math.max(0.3, 0.12 * r) + tmax; hA = 8; hB = ty.length + tmax + wall + 1; }
    else if (ty.mode === 'dowel') { rHole = r + tmax; hA = hB = ty.length / 2 + 0.5 + wall + 1; }
    else { rHole = r + tmax; hA = 8; hB = ty.length / 2 + 0.5 + wall + 1; }
    hA = Math.max(hA, 7); hB = Math.max(hB, 7);
    const S = Math.max(16, Math.ceil(2 * (rHole + wall) + 3));
    let x = 0;
    tols.forEach((tol, i) => {
      const label = `${LETTER[ty.mode]} ${fmtMM(tol)}`;
      // A: lower block (0..hA), B: upper block (hA..hA+hB), cut face at z = hA, centre (S/2, S/2)
      const cA = [x + S / 2, y0 + S / 2];
      let A = W.Manifold.cube([S, S, hA], false).translate([x, y0, 0]);
      let B = W.Manifold.cube([S, S, hB], false).translate([x, y0, hA]);
      const base = [cA[0], cA[1], hA];
      let dowel = null;
      if (ty.mode === 'plug') {
        const tan = Math.tan((ty.taper * Math.PI) / 180), h = ty.height, r1 = Math.max(r * 0.25, r - h * tan), below = 1;
        const plug = W.Manifold.cylinder(h + below, r, r1, 48, false).translate([base[0], base[1], hA - below]);
        let sock = W.Manifold.cylinder(h + tol + below + tol, r + tol, r1 + tol, 48, false).translate([base[0], base[1], hA - below - tol]);
        let plugK = plug;
        if (ty.key) { // keyed like a real cut (flat on +x)
          const kp = W.Manifold.cube([2 * r + 2, 4 * r + 4, h + below + 2], false).translate([base[0] + 0.6 * r, base[1] - 2 * r - 2, hA - below - 1]);
          const ks = W.Manifold.cube([2 * r + 2, 4 * r + 4, h + 2 * tol + below + 2], false).translate([base[0] + 0.6 * r + tol, base[1] - 2 * r - 2, hA - below - tol - 1]);
          plugK = plug.subtract(kp); plug.delete(); kp.delete(); const s2 = sock.subtract(ks); sock.delete(); ks.delete(); sock = s2;
        }
        const A2 = A.add(plugK), B2 = B.subtract(sock); A.delete(); B.delete(); plugK.delete(); sock.delete(); A = A2; B = B2;
      } else {
        const o = { mode: ty.mode, radius: r, length: ty.length, tol, wall, depthExtra: 0.5, key: !!ty.key };
        const res = C.applyJoint(A, B, [{ p: base, axis: [0, 0, 1] }], o);
        A.delete(); B.delete(); A = res.A; B = res.B;
        if (res.clashes) notes.push(tl('{label}: Prüfung meldet eine Berührung im Gegenloch.', { label }));
        if (res.dowel) dowel = res.dowel;
      }
      // Flip B (cut face up) and place it next to A
      const xB = x + S + 2;
      const Bf = B.rotate([180, 0, 0]); B.delete();
      const bb = Bf.boundingBox();
      let Bp = Bf.translate([xB - bb.min[0], y0 - bb.min[1], -bb.min[2]]); Bf.delete();
      A = engrave(A, label, x + S / 2, y0, Math.min(hA / 2, hA - 2));
      Bp = engrave(Bp, label, xB + S / 2, y0, Math.min(hB / 2, 3.5));
      out.push({ mode: ty.mode, side: 'A', tol, m: A }, { mode: ty.mode, side: 'B', tol, m: Bp });
      if (dowel) {
        // Print dowels lying down (stronger), behind the pair
        const d0 = dowel.rotate([0, 90, 0]); dowel.delete();
        const db = d0.boundingBox();
        const dp = d0.translate([x - db.min[0], y0 + S + 2 - db.min[1], -db.min[2]]); d0.delete();
        out.push({ mode: ty.mode, side: 'Dübel', tol, m: dp });
      }
      x += 2 * S + 2 + gap;
    });
    y0 += S + rowGap + (ty.mode === 'dowel' ? 2 * r + 2 : 0);
  }
  return { parts: out, notes };
}
