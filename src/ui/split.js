// Automatic split onto the build volume: plan preview and execution (search runs in the worker, see chop.js)
import * as THREE from 'three';
import * as C from '../core.js';
import { $, fmt, PART_COLORS, reportError, state, status } from './context.js';
import { connOpts } from './connectors.js';
import { camera, scene } from './scene.js';
import { meshArrays } from './mesh.js';
import { runCut } from './cut.js';
import { buildFits } from './parts.js';
import { layParts } from './bed.js';
import { getWorker, workerCall } from './workers.js';
import { tl, tln } from '../i18n.js';

// Automatic split: part being planned, plans from the worker, shown plan, preview meshes
export const chop = { idx: -1, part: null, plans: [], sel: -1, conn: null, group: new THREE.Group() };
function chopTarget() {
  const big = state.parts.map((p, i) => [i, p]).filter(([, p]) => buildFits(C.bbox(p.m).size, p) === 'no');
  if (!big.length) return -1;
  if (big.some(([i]) => i === state.selected)) return state.selected;
  return big.sort((x, y) => y[1].m.volume() - x[1].m.volume())[0][0];
}
function chopDropPreview() {
  chop.group.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
  chop.group.clear();
  if (chop.part && chop.part.mesh) chop.part.mesh.visible = !chop.part.hidden;
}
export function chopClear() {
  chopDropPreview();
  chop.idx = -1; chop.part = null; chop.plans = []; chop.sel = -1;
  $('chopPlans').hidden = true; $('chopPlans').textContent = ''; $('chopActs').hidden = true;
}
function chopShow(k) {
  const p = chop.part, plan = chop.plans[k]; if (!p || !plan || !p.mesh) return;
  chopDropPreview(); chop.sel = k;
  p.mesh.visible = false;
  // Pieces pulled slightly apart from the part centre, so the seams are visible
  const c = p.center || [0, 0, 0], d = Math.hypot(...C.bbox(p.m).size) * 0.04;
  plan.pieces.forEach((pc, i) => {
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pc.pos, 3)); g.setIndex(new THREE.BufferAttribute(pc.tri, 1)); g.computeVertexNormals(); g.computeBoundingBox();
    const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: PART_COLORS[i % PART_COLORS.length], roughness: 0.6, metalness: 0.05, side: THREE.DoubleSide }));
    const bc = new THREE.Vector3(); g.boundingBox.getCenter(bc);
    const v = bc.sub(new THREE.Vector3(...c)); const l = v.length() || 1;
    m.position.copy(p.mesh.position).addScaledVector(v, d / l);
    chop.group.add(m);
  });
  [...$('chopPlans').children].forEach((b, i) => b.setAttribute('aria-pressed', String(i === k)));
}
function chopRenderPlans() {
  const box = $('chopPlans'); box.textContent = '';
  const best = Math.min(...chop.plans.map((x) => x.seam));
  chop.plans.forEach((pl, k) => {
    const b = document.createElement('button'); b.type = 'button';
    const t = document.createElement('span'); t.textContent = tl('Vorschlag {k}: {n} Teile, {cuts}', { k: k + 1, n: pl.parts, cuts: tln(pl.steps.length, '1 Schnitt', '{n} Schnitte') });
    const sm = document.createElement('small');
    const bits = [tl('Nähte zusammen ca. {v} cm', { v: fmt(pl.seamLen / 10, 0) })];
    if (chop.plans.length > 1) bits.push(pl.seam <= best * 1.02 ? tl('unauffälligste Nähte') : tl('Nähte {p} % auffälliger', { p: fmt(((pl.seam / best) - 1) * 100, 0) }));
    if (pl.weak) bits.push(tln(pl.weak, '1 Schnittstelle zu schmal für Verbinder', '{n} Schnittstellen zu schmal für Verbinder'));
    if (pl.pieces.some((x) => x.up)) bits.push(tl('mit gekippten Teilen'));
    sm.textContent = bits.join(' · ');
    b.append(t, sm); b.onclick = () => chopShow(k);
    box.append(b);
  });
  box.hidden = false; $('chopActs').hidden = false;
}

// Wire up event handlers and initial state; called once from app.js
export function setupSplit() {
  // The worker searches cut plans for one part that is too big (working mesh, beam search over plane cuts) and
  // returns up to three. Each is previewed as coloured pieces in place of the part; "Übernehmen" replays the chosen
  // plan on the original with connectors.
  scene.add(chop.group);
  $('autoSplit').onclick = async () => {
    if (state.working) return;
    chopClear();
    const idx = chopTarget();
    if (idx < 0) { status(tl('Alle Teile passen schon in den Bauraum (zum Teil flach auf der Platte gedreht), nichts zu tun.'), 'info'); return; }
    if (!getWorker()) { status(tl('Das automatische Aufteilen braucht die Hintergrund-Berechnung, die hier nicht verfügbar ist.'), 'warn'); return; }
    const p = state.parts[idx];
    const bv = [Number($('bvx').value), Number($('bvy').value), Number($('bvz').value)], margin = Number($('bvMargin').value) || 0;
    const view = $('chopView').checked ? camera.getWorldDirection(new THREE.Vector3()).toArray() : null;
    const cm = $('chopConn').value;
    const conn = cm === 'none' ? null : connOpts(cm);
    state.working = true; document.body.classList.add('is-busy', 'working');
    status(tl('Suche die beste Aufteilung für {name} …', { name: p.name }), 'busy');
    try {
      const a = meshArrays(p.m);
      const r = await workerCall({ job: 'chopPlan', lo: a, bv, margin, tip: $('chopTip').checked, view, conn });
      if (!r.plans.length) { status(tl('Für {name} wurde in {s} s keine Aufteilung gefunden. Etwas weniger Sicherheitsabstand oder „Teile dürfen gekippt werden“ versuchen.', { name: p.name, s: Math.round(r.ms / 1000) }), 'warn'); return; }
      chop.idx = idx; chop.part = p; chop.plans = r.plans; chop.conn = conn;
      chopRenderPlans(); chopShow(0);
      const more = state.parts.filter((x, i) => i !== idx && buildFits(C.bbox(x.m).size, x) === 'no').length;
      status(tln(r.plans.length, '1 Vorschlag für {name} (gesucht in {s} s). Vorschlag anklicken zum Ansehen, dann „Übernehmen“.', '{n} Vorschläge für {name} (gesucht in {s} s). Vorschlag anklicken zum Ansehen, dann „Übernehmen“.', { name: p.name, s: fmt(r.ms / 1000, 1) }) + (more ? ' ' + tln(more, 'Danach ist noch 1 weiteres Teil zu groß.', 'Danach sind noch {n} weitere Teile zu groß.') : ''), 'ok');
    } catch (e) { reportError(e); }
    finally { state.working = false; document.body.classList.remove('is-busy', 'working'); }
  };
  $('chopCancel').onclick = () => { chopClear(); status(tl('Vorschläge verworfen.'), 'info'); };
  $('chopApply').onclick = async () => {
    const plan = chop.plans[chop.sel], idx = state.parts.indexOf(chop.part);
    if (!plan || idx < 0 || state.working) return;
    const conn = chop.conn, n = plan.steps.length;
    chopClear();
    const before = new Set(state.parts);
    await runCut({
      idx, msgBusy: tl('Schneide {name} in {k} Teile ({cuts}) …', { name: state.parts[idx].name, k: plan.parts, cuts: tln(n, '1 Schnitt', '{n} Schnitte') }),
      job: { kind: 'chop', steps: plan.steps }, conn, histLabel: tl('Automatisch aufteilen'),
      after: () => {},
    });
    // New parts: lay them in their best pose, or (tipping allowed) at least turn the ones that only fit tipped
    const fresh = state.parts.map((x, i) => (before.has(x) ? -1 : i)).filter((i) => i >= 0);
    if (fresh.length && $('status').dataset.kind !== 'error' && ($('chopLay').checked || $('chopTip').checked)) {
      const msg = $('status').textContent, kind = $('status').dataset.kind;
      const r = await layParts(fresh, { onlyMisfits: !$('chopLay').checked, quiet: true });
      status(r && r.msg ? `${msg} ${r.msg}` : msg, r && r.kind === 'warn' ? 'warn' : kind);
    }
    const still = state.parts.filter((x) => buildFits(C.bbox(x.m).size, x) === 'no').length;
    if (still && $('status').dataset.kind !== 'error') status(`${$('status').textContent} ` + tln(still, 'Noch 1 Teil ist zu groß: „Aufteilung vorschlagen“ erneut drücken.', 'Noch {n} Teile sind zu groß: „Aufteilung vorschlagen“ erneut drücken.'), 'warn');
  };
}
