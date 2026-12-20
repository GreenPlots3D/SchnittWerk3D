// Lay parts on the print bed in the pose that suits printing best (see src/bedpose.js for the rating)
import * as THREE from 'three';
import { $, fmt, reportError, state, status } from './context.js';
import { meshArrays } from './mesh.js';
import { workerCall } from './workers.js';
import { ensureSeams, seamsOf } from './joint-tool.js';
import { snapCut, trimHistory, updateUndoButtons } from './history.js';
import { applyExplode, frameCamera } from './view.js';
import { renderPartList } from './parts.js';
import { xfApply } from './transform.js';
import { tl, tln } from '../i18n.js';

// Usable build volume: minus the safety margin, as in the automatic split (plus a small rounding allowance)
export function bedSize(withMargin = true) {
  const m = withMargin ? Number($('bvMargin').value) || 0 : 0;
  return ['bvx', 'bvy', 'bvz'].map((id) => Math.max(1, Number($(id).value) - m) + 0.5);
}

// Known cut faces of a part as outward normals. Found from the faces it shares with its neighbours while the
// parts still sit where they were cut; kept on the part (p.cutDirs) and turned along when the part is rotated.
export async function rememberCuts() {
  const pr = ensureSeams(); if (pr) await pr;
  state.parts.forEach((p, i) => {
    const found = seamsOf(i).map((s) => ({ n: s.cap.normal.slice(), area: s.cap.area }));
    if (!found.length) return;
    const list = p.cutDirs ? p.cutDirs.slice() : [];
    for (const f of found) if (!list.some((c) => c.n[0] * f.n[0] + c.n[1] * f.n[1] + c.n[2] * f.n[2] > 0.999)) list.push(f);
    p.cutDirs = list;
  });
}

// Best poses of one part, from the worker. Falls back to the bed without margin if nothing fits with it.
export async function posesOf(p) {
  const a = meshArrays(p.m);
  const ask = (bed) => workerCall({ job: 'bedPoses', pos: a.pos.slice(), tri: a.tri.slice(), bed, cuts: p.cutDirs || [], max: 5 });
  let r = await ask(bedSize(true));
  if (r.poses.length && !r.poses[0].fits) { const r2 = await ask(bedSize(false)); if (r2.poses.length && r2.poses[0].fits) r = r2; }
  return Object.assign(r.poses, { current: r.current });
}

// Rotation that puts direction d onto the bed
export function quatDown(d) { return new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(...d), new THREE.Vector3(0, 0, -1)); }

// Short description of a pose for the status line
export function poseText(c) {
  const bits = [];
  if (c.cut > 1) bits.push(tl('Schnittfläche unten ({a} cm²)', { a: fmt(c.cut / 100, 0) }));
  else bits.push(tl('{a} cm² liegen flach auf', { a: fmt(c.flat / 100, 0) }));
  bits.push(c.over > 100 ? tl('Überhänge ca. {a} cm²', { a: fmt(c.over / 100, 0) }) : tl('kaum Überhänge'));
  bits.push(tl('{h} mm hoch', { h: fmt(c.h, 0) }));
  if (!c.fits) bits.push(tl('passt so nicht in den Bauraum'));
  return bits.join(', ');
}

// Lay the given parts (all when omitted) in their best pose. One undo step for all of them.
// onlyMisfits: only parts that do not fit the build volume as they lie.
export async function layParts(list = null, { onlyMisfits = false, quiet = false } = {}) {
  if (state.working || !state.parts.length) return;
  const t0 = performance.now();
  try {
    status(tl('Suche für jedes Teil die beste Lage auf dem Druckbett …'), 'busy');
    await rememberCuts();
    const idx = list || state.parts.map((_, i) => i);
    const plan = [];
    for (const i of idx) {
      const p = state.parts[i]; if (!p) continue;
      const cs = await posesOf(p); if (!cs.length) continue;
      const best = cs[0], now = cs.current;
      if (onlyMisfits && now && now.fits) continue;
      // Keep the current pose when it is (nearly) as good, or when no pose gives a stable stand and the part
      // fits as it is (then the pose it was modelled in is the better guess)
      if (best.current || (now && now.fits === best.fits && now.score >= best.score - 1)) continue;
      if (now && now.fits && !best.stable) continue;
      plan.push({ p, c: best });
    }
    if (!plan.length) { const msg = tl('Alle Teile liegen schon in ihrer besten Lage.'); if (!quiet) status(msg, 'ok'); return { msg: quiet ? '' : msg, kind: 'ok' }; }
    state.history.push(snapCut(tl('Optimal hinlegen'))); state.redo = []; trimHistory(); updateUndoButtons();
    let k = 0;
    for (const { p, c } of plan) {
      const i = state.parts.indexOf(p); if (i < 0) continue;
      status(tl('Lege {name} hin ({k} von {n}) …', { name: p.name, k: ++k, n: plan.length }), 'busy');
      await xfApply(i, quatDown(c.d), new THREE.Vector3(), -1, { noHist: true, quiet: true });
    }
    if ($('explodeMode').value !== 'plate') $('explodeMode').value = 'plate';
    applyExplode(); renderPartList(); frameCamera();
    const cut = plan.filter((x) => x.c.cut > 1).length, miss = plan.filter((x) => !x.c.fits).length;
    const secs = (performance.now() - t0) / 1000;
    const v = { s: secs < 10 ? fmt(secs, 1) : Math.round(secs), cut };
    const msg = (cut ? tln(plan.length, '1 Teil optimal hingelegt ({s} s), {cut} davon mit der Schnittfläche nach unten.', '{n} Teile optimal hingelegt ({s} s), {cut} davon mit der Schnittfläche nach unten.', v) : tln(plan.length, '1 Teil optimal hingelegt ({s} s).', '{n} Teile optimal hingelegt ({s} s).', v))
      + (miss ? ' ' + tln(miss, '1 passt in keiner Lage in den Bauraum.', '{n} passen in keiner Lage in den Bauraum.') : '')
      + ' ' + tl('Andere Lage für ein Teil: Teil wählen, im Werkzeug Druckplatte „Automatisch ausrichten“ blättert die nächstbesten durch.');
    const kind = miss ? 'warn' : 'ok';
    if (!quiet) status(msg + ' ' + tl('Strg+Z macht alles in einem Schritt rückgängig.'), kind);
    return { msg, kind };
  } catch (e) { reportError(e); return null; }
}

// Wire up event handlers and initial state; called once from app.js
export function setupBed() {
  $('layAll').onclick = () => layParts();
}
