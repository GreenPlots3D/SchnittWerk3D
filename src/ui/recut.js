// Editable last cut: after a cut with the selection tools the cut kind and its settings (stub length, wall angle,
// size, tilt, shape, insert depth) stay editable. A change cuts the original again with the same selection and
// replaces the resulting parts in place. The cut stays editable while its parts are untouched: any other editing
// step (a new selection, colouring, connectors, another cut, undo) fixes it.
import { $, fmt, state, status } from './context.js';
import { capTypeAt } from './connectors.js';
import { faceOpts, initCapTypes, OPEN_R, reg, regionPlanBg, topoOf } from './region-tool.js';
import { capOpts, insOpts, renderRegionPanel } from './region-preview.js';
import { setStubGhost } from './stub-ghost.js';
import { runCut } from './cut.js';
import { applyExplode } from './view.js';
import { updatePlanePreview } from './cut-plane.js';
import { tl } from '../i18n.js';

// active: { entry, orig, parts, job, plan, line0, faceSig, kind, capTypes, capStub, timer, running, again }
export const rc = { active: null };
const FACE_KEYS = ['face', 'depth', 'angle', 'tiltF', 'tiltS', 'size', 'shape', 'shiftS', 'shiftV', 'rectW', 'rectH', 'rectRot'];
const faceSig = () => JSON.stringify(faceOpts());

// Called by the region cut once it has replaced the part with its pieces
export function recutBegin(a) {
  rc.active = { ...a, entry: state.history[state.history.length - 1], faceSig: faceSig(), kind: $('cutFace').value, timer: 0, running: false, again: false };
  renderRecut();
}
// The pieces of the cut are still shown unchanged and the cut is still the latest step
export function recutValid() {
  const a = rc.active; if (!a) return false;
  if (state.history[state.history.length - 1] !== a.entry) return false;
  const i = state.parts.indexOf(a.parts[0]);
  return i >= 0 && a.parts.every((p, k) => state.parts[i + k] === p);
}
// Visible as the card "Edit cut"? Drops a cut that is no longer valid.
export function recutShown() {
  if (rc.active && !rc.active.running && !recutValid()) recutEnd();
  return !!rc.active;
}
// Fix the cut (button "Done", or the next editing step). Settings changed meanwhile stay in the fields.
export function recutEnd() {
  const a = rc.active; if (!a) return;
  clearTimeout(a.timer); rc.active = null;
  // the pulled-out parts keep their handle at distance 0 only while the cut can still be edited
  for (const q of state.parts) q.pulledOut = false;
  // the glassy rest belongs to "Edit cut": back to the normal view, so the next tool works on the solid model
  setStubGhost(false);
  renderRecut();
}
export function renderRecut() {
  const on = !!rc.active;
  $('regionStep2').classList.toggle('recut', on);
  $('recutBar').hidden = !on;
  // both main buttons live in the panel footer: show "Done" instead of "Cut"
  $('recutDone').hidden = !on; $('regionCut').hidden = on;
  if (on) $('recutParts').textContent = tl('Teile: {names}', { names: rc.active.parts.map((p) => p.name).join(', ') });
  renderRegionPanel();
}
// A field of the cut kind changed while the cut is editable: cut again shortly after the last change
export function recutChanged() {
  const a = rc.active; if (!a) return false;
  if (!recutValid()) { recutEnd(); return false; }
  clearTimeout(a.timer);
  a.timer = setTimeout(() => pump(a), 450);
  status(tl('Schnitt wird gleich mit den neuen Werten neu berechnet …'), 'busy');
  return true;
}
async function pump(a) {
  if (a.running) { a.again = true; return; }
  a.running = true;
  try {
    do {
      a.again = false;
      while (state.working) await new Promise((r) => setTimeout(r, 150));
      if (rc.active !== a || !recutValid()) { if (rc.active === a) recutEnd(); return; }
      await recutOnce(a);
    } while (a.again && rc.active === a);
  } finally { a.running = false; renderRecut(); }
}
async function recutOnce(a) {
  const kind = $('cutFace').value, sig = faceSig();
  // The plan of the separation line depends on the face settings (support surface, stub outline): plan again from
  // the stored selection, without snapping it a second time
  if (sig !== a.faceSig) {
    const T = topoOf(a.orig);
    const line = { ...stripFace(a.line0), ...faceOpts() };
    const plan = await regionPlanBg(a.orig, T, Uint8Array.from(a.plan.lab), null, { noPlan: false, snap: false, follow: a.job.follow, openR: T.refLen * OPEN_R, line, capOpt: capOpts(), overrides: [] });
    if (rc.active !== a) return;
    if (!plan || !plan.caps.length) { status(tl('Mit diesen Werten findet sich keine Trennlinie mehr. Bitte die Werte zurückstellen.'), 'warn'); return; }
    a.plan = plan; a.faceSig = sig;
  }
  if (kind !== a.kind) { a.capTypes = withPlan(a, () => initCapTypes(a.plan.caps, [])); a.kind = kind; }
  const plan = a.plan, line = { ...stripFace(a.line0), ...faceOpts() };
  const opts = withPlan(a, () => plan.caps.map((c, i) => (capTypeAt(i) === 'insert' ? { type: 'insert', ...insOpts(), conn: null } : { type: 'flat', ...capOpts(), stub: !!(c.flush && c.flush.sunk && (a.capStub[i] ?? c.flush.auto ?? true)), conn: null })));
  const job = { ...a.job, line, caps: plan.caps.map((c, i) => ({ center: c.center, opt: opts[i] })),
    plan: a.job.plan ? { loops: plan.loops, caps: plan.caps, extra: plan.extra, lab: plan.lab, untangled: plan.untangled, pos: plan.T && plan.T !== a.orig.topo ? plan.T.pos : null } : null };
  const idx = state.parts.indexOf(a.parts[0]);
  await runCut({
    idx, part: a.orig, replace: a.parts.length, look: a.parts, noHist: true, noExplode: true, recut: true, job,
    msgBusy: tl('Schneide neu mit den geänderten Werten …'),
    msgDone: (secs) => tl('Schnitt angepasst ({s} s). Weitere Werte ändern oder mit „Fertig“ abschließen.', { s: secs < 10 ? fmt(secs, 1) : Math.round(secs) }),
    after: (np) => { a.parts = np; state.selected = idx; },
  });
  // the new pieces stand where the old ones stood (their pull and hand offsets were handed down)
  if (a.parts[0] && state.parts.includes(a.parts[0])) { applyExplode(); updatePlanePreview(); }
}
// capTypeAt and initCapTypes read the plan and the line types from the selection state, which is empty while a cut
// is being edited: lend them the cut's values for the call
function withPlan(a, fn) {
  const keep = { plan: reg.plan, capTypes: reg.capTypes };
  reg.plan = a.plan; reg.capTypes = a.capTypes;
  try { return fn(); } finally { reg.plan = keep.plan; reg.capTypes = keep.capTypes; }
}
function stripFace(line) { const o = { ...line }; for (const k of FACE_KEYS) delete o[k]; return o; }

// Wire up event handlers and initial state; called once from app.js
export function setupRecut() {
  $('recutDone').onclick = () => {
    recutEnd();
    status(tl('Schnitt abgeschlossen.'), 'ok');
  };
}
