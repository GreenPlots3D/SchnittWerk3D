// Mode and tool switching, keyboard shortcuts, theme, global refresh
import * as THREE from 'three';
import { rc, recutEnd } from './recut.js';
import { $, lassoLike, state, status } from './context.js';
import { asug, clearRegion, keepRegion, prefetchPartition, prepTopo, recomputeRegion, reg, renderAutoPanel, setKeepRegion } from './region-tool.js';
import { joint, jointDeleteBuilt, jointEnter, jointExit, jointRedraw, renderJointPanel } from './joint-tool.js';
import { placing, setPlacing, updateConnBox, updatePlaceBox } from './connectors.js';
import { pushEdit, redoStep, restoring, undoStep } from './history.js';
import { controls, resize } from './scene.js';
import { canCut } from './cut.js';
import { renderPalette, setBucket, setPaintActive, showRestoredSelection, syncPaintTools } from './paint.js';
import { handDelete, handMark, handSel, handSelectAll } from './hand-tool.js';
import { xfMode } from './transform.js';
import { txt0 } from './modeling.js';
import { cur, deletePart, renderPartList } from './parts.js';
import { saveProject } from './project.js';
import { updatePlanePreview } from './cut-plane.js';
import { contourDepthEmpty, contourEnter, contourExtHit, contourFollowing, refreshOutline } from './contour.js';
import { clearSuggestions } from './suggest.js';
import { lassoClose, lassoReset, lassoUndoPoint } from './lasso.js';
import { stepBrush, updateBrushLabel } from './brush.js';
import { renderRegionPanel } from './region-preview.js';
import { footSync, helpRefresh, hintFirstTime } from './layout.js';
import { tl } from '../i18n.js';
import { pullArrowsSync } from './pull-arrow.js';
import { partLabelsSync } from './part-labels.js';

// The build plate tool and the build tool (primitives, booleans) share the transform gizmo and its mode.
let xfView = 'plate';
export function setMode(m) {
  const wasJoint = state.mode === 'joint', enteringContour = m === 'contour' && state.mode !== 'contour';
  if (m !== state.mode) state.flat = null;
  // Leaving the region tools always ends colouring; its selection is put aside
  if (m !== 'region' && reg.paint) setPaintActive(false);
  state.mode = m;
  if (wasJoint && m !== 'joint') jointExit();
  const tool = m === 'region' ? reg.tool : m === 'xform' && xfView === 'build' ? 'build' : m;
  $('xfPlate').hidden = tool !== 'xform'; $('xfBuild').hidden = tool !== 'build';
  $('xfApply').textContent = tool === 'build' ? tl('Lage übernehmen') : tl('Drehung übernehmen');
  $('moreBtn').setAttribute('aria-pressed', String(tool === 'text' || tool === 'build'));
  if (m === 'joint') $('connMore').open = true;
  const painting = !!(m === 'region' && reg.paint);
  // Exactly one tool is marked in the toolbar: while colouring that is the colour tool, its selection tool is
  // chosen in the panel
  document.querySelectorAll('[data-tool]').forEach((b) => b.setAttribute('aria-pressed', String(painting ? b.dataset.tool === 'paint' : b.dataset.tool === tool)));
  document.body.className = document.body.className.replace(/\btool-\S+/g, '').trim();
  document.body.classList.add('tool-' + tool);
  const info = TOOLS[tool];
  document.body.classList.toggle('paint-mode', painting);
  if (painting) syncPaintTools();
  $('toolTitle').textContent = painting ? `${tl('Einfärben')} · ${info.title}` : info.title; $('toolSub').textContent = painting ? tl('Fläche auswählen, Filament wählen, einfärben') : info.sub;
  $('toolIcon').innerHTML = `<use href="#${painting ? 'i-paint' : info.icon}"/>`;
  $('paintBox').hidden = !painting;
  if (asug.mesh) renderAutoPanel();
  if (m === 'region') prefetchPartition();
  $('wandOpts').hidden = tool !== 'wand'; $('lassoOpts').hidden = !lassoLike(tool); $('lassoFreeRow').hidden = tool !== 'lasso'; $('pathGlassRow').hidden = tool !== 'path'; $('lassoHelpMagnet').hidden = tool !== 'lasso'; $('lassoHelpPath').hidden = tool !== 'path'; $('brushOpts').hidden = tool !== 'brush'; $('autoOpts').hidden = tool !== 'auto';
  $('snapRow').hidden = tool === 'auto' || lassoLike(tool);
  if (tool === 'brush') updateBrushLabel();
  // In brush mode the right mouse button rotates the view and the middle one pans it
  controls.mouseButtons = tool === 'brush'
    ? { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE }
    : { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
  $('planeCtl').hidden = m !== 'plane';
  $('pickCtl').hidden = m !== 'pick';
  $('regionCtl').hidden = m !== 'region';
  $('cutBtn').hidden = m === 'pick' || m === 'region' || m === 'joint' || m === 'xform' || m === 'text' || m === 'hand';
  $('textCtl').hidden = m !== 'text';
  $('xformCtl').hidden = m !== 'xform';
  $('handCtl').hidden = m !== 'hand';
  $('jointCtl').hidden = m !== 'joint';
  if (m !== 'joint') $('connBox').hidden = true; // connectors only in the connector tool
  if (m !== 'pick') { clearSuggestions(); }
  if (!keepRegion) clearRegion();
  setKeepRegion(false);
  $('contourCtl').hidden = m !== 'contour';
  document.body.classList.toggle('contour-mode', m === 'contour');
  if (m === 'contour') requestAnimationFrame(() => { resize(); if (enteringContour) contourEnter(); refreshOutline(); });
  else requestAnimationFrame(resize);
  updateConnBox(); updatePlaceBox();
  xfMode(m);
  handMark();
  if (m === 'joint' && !wasJoint && !restoring) { joint.done = ''; jointEnter(state.selected); }
  updatePlanePreview();
  $('cutBtn').disabled = !canCut();
  updateHint();
  if (state.parts.length && $('status').dataset.kind !== 'busy') status(`${info.title}: ${$('hintText').textContent}`, 'info');
  helpRefresh(); hintFirstTime(tool); footSync();
}
export const TOOLS = {
  wand: { title: tl('Zauberstab'), sub: tl('Bauteil anklicken, Grenze folgt den Kehlen'), icon: 'i-wand' },
  brush: { title: tl('Pinsel'), sub: tl('Auswahl von Hand malen'), icon: 'i-brush' },
  lasso: { title: tl('Magnet-Lasso'), sub: tl('Punkte setzen, Linie rastet in die Kehlen ein'), icon: 'i-lasso' },
  path: { title: tl('Pfad'), sub: tl('Eigene Schnittlinie: gerade Linien von Punkt zu Punkt'), icon: 'i-path' },
  auto: { title: tl('Punkte'), sub: tl('Grün = ab, Rot = bleibt'), icon: 'i-points' },
  pick: { title: tl('Engstelle'), sub: tl('Ebener Schnitt an der schmalsten Stelle'), icon: 'i-neck' },
  plane: { title: tl('Ebene'), sub: tl('Gerader Schnitt durchs ganze Teil'), icon: 'i-plane' },
  contour: { title: tl('Kontur'), sub: tl('Schnittlinie in einer Ansicht zeichnen'), icon: 'i-pen' },
  joint: { title: tl('Verbinder'), sub: tl('Nach dem Schnitt auf der Schnittfläche setzen'), icon: 'i-magnet' },
  hand: { title: tl('Teile'), sub: tl('Auswählen, verschieben, entfernen'), icon: 'i-hand' },
  xform: { title: tl('Druckplatte'), sub: tl('Drehen, Fläche nach unten legen, abflachen'), icon: 'i-rotate' },
  build: { title: tl('Grundkörper und Verknüpfen'), sub: tl('Körper hinzufügen, Teile vereinen oder abziehen'), icon: 'i-cube' },
  text: { title: tl('Text'), sub: tl('Schrift vertieft, erhaben aufsetzen oder als eigenes Teil'), icon: 'i-text' },
};
export function setTool(t) {
  // another tool fixes a cut that is still editable ("Edit cut" belongs to the tool that made the cut)
  if (rc.active && !(state.mode === 'region' && !reg.paint && t === reg.tool)) recutEnd();
  if (t === 'paint') {
    // F switches between colouring and cutting; each keeps its own selection
    const on = !(reg.paint && state.mode === 'region');
    if (!on && reg.bucket) setBucket(false);
    setPaintActive(on);
    setKeepRegion(true);
    setMode('region'); renderPalette(); renderRegionPanel(); setBucket(reg.bucket);
    showRestoredSelection();
    return;
  }
  // Toolbar tools always belong to cutting
  const fromPaint = !!(reg.paint && state.mode === 'region');
  if (reg.bucket) setBucket(false);
  if (fromPaint) setPaintActive(false);
  if (state.mode === 'region' && (reg.ops.length || reg.seeds.length || reg.lasso.pts.length) && t !== reg.tool && (t === 'auto' || reg.tool === 'auto' || !['wand', 'brush', 'lasso', 'path'].includes(t) || (lassoLike(reg.tool) && reg.lasso.pts.length))) pushEdit(tl('Werkzeugwechsel'));
  if (t === 'wand' || t === 'brush' || t === 'auto' || lassoLike(t)) {
    // Magic wand and brush work on the same selection; it is kept when switching
    setKeepRegion(state.mode === 'region' && reg.tool !== 'auto' && t !== 'auto');
    // An open (unclosed) lasso is discarded when switching; a closed one stays part of the selection
    if (keepRegion && lassoLike(reg.tool) && t !== reg.tool) { const L = reg.lasso; lassoReset(); if (!L.closed) reg.lasso.op = L.op; }
    reg.tool = t; setMode('region'); renderRegionPanel();
    if (fromPaint && keepRegion) showRestoredSelection();
  }
  else if (t === 'build' || t === 'xform') {
    xfView = t === 'build' ? 'build' : 'plate';
    setMode('xform');
    $(t === 'build' ? 'xfMove' : 'xfRotate').click();
  }
  else setMode(t);
}
export function updateHint() {
  const tool = state.mode === 'region' ? reg.tool : state.mode === 'xform' && xfView === 'build' ? 'build' : state.mode;
  const has = !!(reg.plan && reg.plan.caps.length);
  if (state.mode === 'region' && reg.paint && reg.bucket) { $('hintText').textContent = tl('Teil anklicken: wird komplett mit dem gewählten Filament eingefärbt. Alt+Klick oder Rechtsklick nimmt die Farbe weg.'); return; }
  if (state.mode === 'region' && reg.paint) {
    $('hintText').textContent = reg.lab ? tl('Links auf ein Filament klicken, dann wird die Auswahl damit eingefärbt. Umschalt+Klick nimmt weitere Flächen dazu, Alt+Klick zieht ab.')
      : { brush: tl('Mit gedrückter linker Maustaste die Fläche zum Einfärben malen, mit Alt radieren.'), lasso: tl('Punkte rund um die Fläche setzen, die eingefärbt werden soll. Die Linie rastet in die Kehlen ein.') }[reg.tool]
        || tl('Fläche zum Einfärben anklicken. Umschalt+Klick nimmt weitere Flächen dazu, Alt+Klick zieht ab.');
    return;
  }
  const txt = {
    wand: has ? tl('Umschalt+Klick fügt weitere Teile hinzu, Alt+Klick zieht ab. Passt alles, links „Schnitt ausführen“.') : tl('Klicke auf das Teil, das ab soll, z. B. Kopf, Arm oder Schwert.'),
    brush: has ? tl('Weiter malen, mit Alt radieren. Drehen: rechte Maustaste oder Leertaste + Ziehen.') : tl('Mit gedrückter linker Maustaste über das Teil malen. Drehen: rechte Maustaste oder Leertaste + Ziehen.'),
    auto: has ? tl('Liegt die Linie falsch, rote Punkte (Rechtsklick) auf das setzen, was bleiben soll.') : tl('Grüner Punkt auf das, was ab soll. Rechtsklick setzt einen roten Punkt.'),
    lasso: has ? tl('Punkte ziehen zum Korrigieren, Klick auf die Linie fügt einen Punkt ein, Alt+Klick löscht einen Punkt.') : (reg.lasso && reg.lasso.pts.length >= 3 ? tl('Auf den ersten (orangen) Punkt klicken oder Enter drücken, um die Linie zu schließen.') : tl('Punkte rund um das Teil setzen, das ab soll. Die Linie rastet in die Kehlen ein.')),
    path: has ? tl('Punkte ziehen zum Korrigieren, Klick auf die Linie fügt dort einen Punkt ein, Alt+Klick oder Rechtsklick löscht einen Punkt.') : (reg.lasso && reg.lasso.pts.length >= 3 ? tl('Auf den ersten (orangen) Punkt klicken oder Enter drücken, um die Linie zu schließen. Klick auf die Linie fügt einen Punkt ein.') : tl('Punkt für Punkt rund um das Teil klicken, das ab soll. Dazwischen laufen gerade Linien. Modell zwischendurch drehen, um hinten weiterzusetzen.')),
    pick: tl('Auf Hals, Arm oder Fuß klicken. Links erscheinen Vorschläge.'),
    plane: tl('Achse, Position und Neigung links einstellen. Die rote Fläche zeigt den Schnitt.'),
    contour: contourDepthEmpty && $('closed').checked ? tl('Innerhalb der Kontur liegt kein Material. Die Kontur muss einen Teil des Modells umschließen.') : contourExtHit && !$('closed').checked ? tl('Achtung: Die gestrichelte Verlängerung schneidet noch durch andere Stellen des Modells. Soll nur ein Bereich heraus, die Kontur rundherum zeichnen und mit Klick auf den ersten Punkt schließen.') : state.pts.length >= 3 && !$('closed').checked ? tl('Klick auf den ersten (gefüllten) Punkt schließt die Kontur, dann wird nur der umfahrene Bereich herausgelöst. Offen bleibt die Linie und wird an beiden Enden verlängert.') : !state.pts.length && contourFollowing() ? tl('Das Modell rechts so drehen, dass der Schnitt gerade durchgeht, dann links die Schnittlinie setzen. Mit dem ersten Punkt bleibt die Blickrichtung fest.') : tl('Links in die Zeichenfläche klicken, um die Schnittlinie zu setzen.'),
    joint: tl('Verbinder ziehen, Klick auf die grüne Fläche setzt einen neuen. Passt alles, links „Verbinder übernehmen“.'),
    text: txt0.at ? tl('Passt die Lage, links „Text anwenden“. Ein neuer Klick setzt den Text woanders hin.') : tl('Auf die Stelle am Modell klicken, an die der Text soll.'),
    hand: tl('Teil anklicken zum Auswählen, Umschalt+Klick für mehrere. Ziehen verschiebt, Entf entfernt.'),
    xform: tl('Am Anfasser ziehen dreht das Teil. Mit „Fläche anklicken“ eine Fläche wählen, die auf der Druckplatte liegen soll.'),
    build: tl('Grundkörper hinzufügen und mit dem Anfasser hinschieben, „Lage übernehmen“, dann vereinen oder abziehen.'),
  }[tool];
  $('hintText').textContent = txt;
  // A single hint location: the status line follows the hint unless it shows a result, a warning or work in progress
  const st = $('status');
  if (state.parts.length && st.dataset.kind === 'info' && txt && TOOLS[tool]) status(`${TOOLS[tool].title}: ${txt}`, 'info');
}
// Light / dark
function applyTheme(t) {
  if (t === 'light') document.documentElement.dataset.theme = 'light'; else delete document.documentElement.dataset.theme;
  try { localStorage.setItem('schnittwerk-theme', t); } catch {}
  for (const b of document.querySelectorAll('#setTheme [data-theme]')) b.setAttribute('aria-pressed', String(b.dataset.theme === (t === 'light' ? 'light' : 'dark')));
}
export function refreshAll() {
  document.body.classList.toggle('has-model', state.parts.length > 0);
  renderPartList(); prepTopo();
  if (state.mode === 'region') prefetchPartition();
  const p = cur();
  if (p) {
    $('selName').textContent = p.name;
  }
  if (state.mode === 'contour') refreshOutline();
  updatePlanePreview();
  $('cutBtn').disabled = !canCut();
  renderPalette();
}

// Wire up event handlers and initial state; called once from app.js
export function setupModes() {
  document.querySelectorAll('[data-tool]').forEach((b) => (b.onclick = () => setTool(b.dataset.tool)));
  // Toolbar tooltips float next to the toolbar (fixed position), so the toolbar needs no horizontal scrollbar
  document.querySelectorAll('.rail button').forEach((b) => b.addEventListener('mouseenter', () => { const t = b.querySelector('.tip'); if (!t) return; const r = b.getBoundingClientRect(); t.style.left = Math.round(r.right + 10) + 'px'; t.style.top = Math.round(r.top + r.height / 2 - t.offsetHeight / 2) + 'px'; }));
  
  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    // In text and number fields the field's own undo applies; otherwise (also in selects, sliders, checkboxes) the
    // app's undo
    const typing = e.target.closest('textarea, input:not([type=range]):not([type=checkbox]):not([type=radio])');
    if (e.target.closest('input, select, textarea') && !(!typing && (e.ctrlKey || e.metaKey) && /^[zy]$/i.test(e.key))) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) redoStep(); else undoStep(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); redoStep(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') { e.preventDefault(); $('file').click(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveProject(); return; }
    // Ctrl+A selects all parts in the parts tool and never selects the interface text
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); if (state.mode === 'hand') handSelectAll(); return; }
    if (e.key === 'Escape') window.getSelection()?.removeAllRanges();
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (state.mode === 'region' && reg.tool === 'brush' && (e.key === '[' || e.key === ']')) { stepBrush(e.key === ']' ? 5 : -5); return; }
    if (state.mode === 'joint' && (e.key === 'Delete' || e.key === 'Backspace') && joint.sel >= 0) { e.preventDefault(); $('jointDel').click(); return; }
    if (state.mode === 'joint' && (e.key === 'Delete' || e.key === 'Backspace') && joint.builtSel) { e.preventDefault(); jointDeleteBuilt(); return; }
    if (state.mode === 'joint' && e.key === 'Escape' && joint.sel >= 0) { joint.sel = -1; renderJointPanel(); jointRedraw(); return; }
    if (state.mode === 'joint' && e.key === 'Enter' && !$('jointApply').hidden && !$('jointApply').disabled) { $('jointApply').click(); return; }
    if (e.key.toLowerCase() === 't') { if (!(reg.paint && state.mode === 'region')) setTool('paint'); setBucket(!reg.bucket); return; }
    const map = { h: 'hand', w: 'wand', b: 'brush', l: 'lasso', d: 'path', p: 'auto', n: 'pick', e: 'plane', k: 'contour', v: 'joint', f: 'paint', r: 'xform', g: 'text', m: 'build' };
    const t = map[e.key.toLowerCase()];
    if (t) { setTool(t); return; }
    if (e.key === 'Escape' && placing) { setPlacing(false); return; }
    // Esc while the last cut is still editable fixes it, like "Done" (the cut stays)
    if (e.key === 'Escape' && state.mode === 'region' && rc.active) { recutEnd(); status(tl('Schnitt abgeschlossen.'), 'ok'); return; }
    if (e.key === 'Escape' && state.mode === 'region') { if (reg.ops.length || reg.seeds.length || reg.lasso.pts.length) pushEdit(tl('Auswahl löschen')); clearRegion(); updatePlanePreview(); updateHint(); }
    if (state.mode === 'region' && lassoLike(reg.tool)) {
      if (e.key === 'Enter' && reg.lasso.pts.length && !reg.lasso.closed) { if (!lassoClose()) status(tl('Für ein geschlossenes Lasso mindestens 3 Punkte setzen.'), 'info'); return; }
      if (e.key === 'Backspace' || e.key === 'Delete') { e.preventDefault(); lassoUndoPoint(); return; }
    }
    if (e.key === 'Enter' && state.mode === 'region' && !$('regionStep2').hidden) $('regionCut').click();
    // Delete removes the selected part (not in the connector tool, not with an active selection/lasso)
    if ((e.key === 'Delete' || e.key === 'Backspace') && state.mode === 'hand') { e.preventDefault(); handDelete(); return; }
    // Esc in the parts tool narrows several parts down to one, and a further Esc (or Esc in any other tool, once nothing
    // else needs it) takes the choice back
    if (e.key === 'Escape' && state.mode === 'hand' && handSel.size > 1) { const k = handSel.has(state.selected) ? state.selected : [...handSel].pop(); handSel.clear(); handSel.add(k); handMark(); return; }
    if (e.key === 'Escape' && state.picked && state.parts.length > 1) { state.picked = false; state.fresh = false; handSel.clear(); handMark(); renderPartList(); pullArrowsSync(); partLabelsSync(); return; }
    if (e.key === 'Delete' && !state.picked) return;
    if (e.key === 'Delete' && state.mode !== 'joint' && !(state.mode === 'region' && (reg.ops.length || reg.lasso.pts.length))) { e.preventDefault(); deletePart(state.selected); }
  });
  try { applyTheme(localStorage.getItem('schnittwerk-theme') || 'dark'); } catch { applyTheme('dark'); }
  document.querySelectorAll('#setTheme [data-theme]').forEach((b) => (b.onclick = () => { applyTheme(b.dataset.theme); if (state.mode === 'contour') refreshOutline(); }));
}
