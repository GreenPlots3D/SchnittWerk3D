// Running cuts: sends plane, contour, region and suggestion cuts to the worker and replaces the parts with the result
import * as C from '../core.js';
import { $, fmt, PART_COLORS, reportError, state, status } from './context.js';
import { applyOps, clearRegion, lineOpts, OPEN_R, reg } from './region-tool.js';
import { capTypeAt, setPlacing } from './connectors.js';
import { gcParts, snapCut, trimHistory } from './history.js';
import { breathe, hiArrays, maxTriSetting, meshArrays, partsFromWorker, realFromArrays, volArea } from './mesh.js';
import { applyExplode, buildPartMesh, explodeTogether, rebuildMeshes, setExplodeTogether } from './view.js';
import { newName } from './parts.js';
import { planeNormal, planeOffset, updatePlanePreview } from './cut-plane.js';
import { clearSuggestions, sug } from './suggest.js';
import { cancelHiPreview, capOpts, insOpts, stubOn } from './region-preview.js';
import { contourAfterCut, contourDepth } from './contour.js';
import { refreshAll } from './modes.js';
import { getWorker, workerCall } from './workers.js';
import { tl, tln } from '../i18n.js';
import { recutBegin, recutEnd } from './recut.js';
import { noteCut, noteCutDone, noteCutFail } from './report.js';

// Common flow for all cuts. job: data for the worker, local(m, isLo): cut on the working mesh (without an
// original: the real result; with an original: working mesh only, without connectors). Re-cutting an editable cut
// passes the original as part, the number of pieces it replaces at idx as replace and the pieces as look (they hand
// down name, colour and position).
export async function runCut(args) {
  const { idx, job, msgBusy, after } = args;
  if (state.working) return;
  const p = args.part || state.parts[idx]; if (!p || !state.parts[idx]) return;
  if (!args.recut) recutEnd();
  const conn = args.conn || null; // only the automatic split drills connectors while cutting
  const t0 = performance.now();
  const rec = noteCut(job, p, idx); // for the error report: what this cut is run with
  state.working = true; document.body.classList.add('is-busy', 'working');
  cancelHiPreview(); // the cut gets the whole machine
  status(msgBusy, 'busy');
  await new Promise((r) => setTimeout(r, 30));
  try {
    let parts, dowel = null, info, dowelList = [];
    // Every cut runs in the worker, also without an original (then the working mesh itself is the result)
    if (!getWorker()) throw new Error(tl('Schneiden braucht die Hintergrund-Berechnung, die hier nicht verfügbar ist. Bitte die Desktop-App oder einen aktuellen Browser verwenden.'));
    const hiA = hiArrays(p) || meshArrays(p.m);
    const loInWorker = !!p.hi && (job.kind === 'xform' || job.kind === 'plane' || job.kind === 'contour' || job.kind === 'pick' || job.kind === 'region');
    const loA = loInWorker && !job.lo ? meshArrays(p.m) : null;
    const r = await workerCall({ job: 'cut', ...job, conn, hi: { pos: hiA.pos, tri: hiA.tri }, ...(loA ? { lo: { pos: loA.pos, tri: loA.tri } } : {}), loInWorker, needLo: true, paint: p.paint || null, maxTri: maxTriSetting() });
    window.__cutTimes = { worker: Math.round(performance.now() - t0), workerInner: r.info.ms };
    if (r.info.cuts === 0) { status(tl('{name} passt schon in den Bauraum, nichts zu tun.', { name: p.name }), 'info'); return; }
    status(tl('Fast fertig, baue die Ansicht auf …'), 'busy');
    await breathe();
    parts = await partsFromWorker(r.parts, null);
    dowel = r.dowel ? realFromArrays(r.dowel) : null;
    dowelList = (r.dowels || []).map((z) => ({ m: realFromArrays(z), count: z.count, r: z.radius, label: `Ø${fmt(z.radius * 2)} × ${fmt(z.length, 0)} mm` }));
    info = r.info;
    await breathe(); // let the window breathe briefly
    // Do not keep empty parts (e.g. from a tiny selection that vanishes on the original)
    const empty = parts.filter((x) => x.m.isEmpty() || x.m.numTri() === 0);
    if (empty.length) {
      parts = parts.filter((x) => !empty.includes(x)); empty.forEach((x) => x.m.delete());
      if (parts.length < 2) { parts.forEach((x) => x.m !== p.m && x.m.delete()); status(tl('Der Schnitt hat kein Teil abgetrennt. Die Auswahl war vermutlich zu klein. Bitte eine größere Auswahl treffen.'), 'warn'); return; }
    }
    if (!args.noHist) state.history.push(snapCut(args.histLabel || (job.kind === 'auto' || job.kind === 'chop' ? tl('Automatisch aufteilen') : tl('Schnitt')))); state.redo = []; trimHistory();
    const hasConn = !!(p.conn || (conn && (info.pins || info.pinsTotal)) || ((job.kind === 'auto' || job.kind === 'chop') && conn) || dowel || dowelList.length);
    // The largest piece keeps the colour of the part that was cut, the others get new colours
    const vols = parts.map((x) => Math.abs(x.m.volume())), keep = vols.indexOf(Math.max(...vols));
    const look = args.look || [];
    const np = parts.map((x, i) => (look[i]
      ? { ...x, name: look[i].name, color: look[i].color, mesh: null, conn: hasConn, rotQ: look[i].rotQ || null, userOff: look[i].userOff ? look[i].userOff.slice() : null, plateOff: look[i].plateOff ? look[i].plateOff.slice() : null, ...(look[i].pull !== undefined ? { pull: look[i].pull } : {}) }
      : { ...x, name: newName(), color: i === keep && !look.length ? p.color : PART_COLORS[state.nextColor++ % PART_COLORS.length], mesh: null, conn: hasConn, rotQ: p.rotQ || null }));
    state.parts.splice(idx, args.replace || 1, ...np);
    if (dowel) state.dowels.push({ m: dowel, count: info.dowelCount || info.pins, r: conn.radius, label: `Ø${fmt(conn.radius * 2)} × ${fmt(conn.length, 0)} mm` });
    for (const z of dowelList) state.dowels.push(z);
    const tA = performance.now();
    after(np, info);
    state.fresh = true;
    for (const x of np) { buildPartMesh(x); await breathe(); } // build meshes one by one, the window stays responsive
    rebuildMeshes(); await new Promise((res) => setTimeout(res, 0)); refreshAll();
    if (window.__cutTimes) { window.__cutTimes.parts = Math.round(tA - t0 - window.__cutTimes.worker); window.__cutTimes.meshes = Math.round(performance.now() - tA); }
    if (!args.noExplode && $('explodeMode').value !== 'plate' && np.length > 1) {
      // Only the new parts move, a short way matching their size, so the cut is visible without sending anything out of view
      // What was shown assembled ("Together") stays assembled: old own pulls and the slider must not come back
      if (explodeTogether) { for (const q of state.parts) { q.pull = 0; q.userOff = null; } $('explode').value = 0; }
      setExplodeTogether(false);
      for (const q of state.parts) q.pulledOut = false;
      np.forEach((x, i) => { if (i !== keep) { x.pulledOut = true; const b = C.bbox(x.m); x.pull = Math.min((state.modelDiag || 100) * 0.25, Math.max(8, 0.6 * Math.max(...b.size))); } });
      applyExplode(); updatePlanePreview();
    }
    const secs = (performance.now() - t0) / 1000;
    const s = secs < 10 ? fmt(secs, 1) : Math.round(secs);
    let msg = p.hi ? tl('Geschnitten in {s} s (Original in voller Auflösung).', { s }) : tl('Geschnitten in {s} s.', { s });
    if (args.msgDone) msg = args.msgDone(secs);
    else if (job.kind === 'auto' || job.kind === 'chop') msg = tl('In {n} Teile zerlegt ({cuts}, {s} s).', { n: np.length, cuts: tln(info.cuts, '1 Schnitt', '{n} Schnitte'), s: Math.round(secs) })
      + (conn && info.missing ? ' ' + tln(info.missing, 'An 1 Stelle war zu wenig Material für Verbinder.', 'An {n} Stellen war zu wenig Material für Verbinder.') : '')
      + (info.blocked ? ' ' + tln(info.blocked, 'Achtung: 1 Schnitt musste durch einen Verbinder gehen, weil kein Ausweichen in den Bauraum passte. Bitte die Teile prüfen oder etwas weniger Verbinder wählen.', 'Achtung: {n} Schnitte mussten durch einen Verbinder gehen, weil kein Ausweichen in den Bauraum passte. Bitte die Teile prüfen oder etwas weniger Verbinder wählen.') : '');
    else if (conn && job.kind !== 'region') {
      const what = { dowel: tl('Dübellöcher'), peg: tl('Zapfen'), magnet: tl('Magnetlöcher') }[conn.mode];
      if (!info.pins) msg += ' ' + tl('Keine {what}: An der Schnittfläche ist nicht genug Material (Durchmesser + 2 × Wand).', { what });
      else if (info.pins < info.requested) msg += ' ' + tl('Nur {k} von {n} {what} passten mit genug Wandstärke.', { k: info.pins, n: info.requested, what });
      else msg += ' ' + (conn.mode === 'peg' ? tl('{n} {what} gesetzt.', { n: info.pins, what }) : tl('{n} {what} je Teil gesetzt ({total} insgesamt).', { n: info.pins, what, total: info.pins * 2 }));
    } else if (info.pins) msg += ' ' + tl('{n} Verbinder gesetzt.', { n: info.pins });
    if (job.kind === 'region' && info.restPieces > 1) { const rest = [np[0], ...np.slice(2)].map((x) => x.name); msg += ' ' + tl('Der Rest war nur über die Auswahl verbunden und ist in {n} getrennte Stücke zerfallen ({names}). Sie stehen jetzt einzeln in der Teileliste.', { n: info.restPieces, names: rest.join(', ') }); }
    if (info.notes && info.notes.length) msg += ' ' + info.notes.join(' ');
    // Report very thin parts (e.g. eyes cut off as a flat disc); a part with a stub or an insert is no disc
    if (job.kind === 'region' && !info.stubs && !(job.caps || []).some((c) => c.opt && c.opt.type === 'insert')) {
      const thin = np.filter((x) => { const va = x.hi ? volArea(hiArrays(x)) : { v: x.m.volume(), a: x.m.surfaceArea() }; return va.a > 0 && (2 * va.v) / va.a < 0.8; });
      if (thin.length) msg += ' ' + tln(thin.length, 'Achtung: {names} ist im Mittel unter 0,8 mm dick und lässt sich kaum sauber drucken. Für Augen und ähnliche Details besser die Schnittart „Einsatz“ wählen (Stück mit Tiefe statt Scheibe) oder einfärben (Taste F).', 'Achtung: {names} sind im Mittel unter 0,8 mm dick und lassen sich kaum sauber drucken. Für Augen und ähnliche Details besser die Schnittart „Einsatz“ wählen (Stück mit Tiefe statt Scheibe) oder einfärben (Taste F).', { names: thin.map((x) => x.name).join(', ') });
    }
    if (info.clash) msg += ' ' + tl('Achtung: Mindestens ein Verbinder passt nicht sauber in sein Gegenloch. Bitte die Teile vor dem Druck prüfen.');
    // Cutting tools only cut; connectors are placed afterwards on the real cut face with the connector tool
    if (args.connHint && np.length > 1) msg += ' ' + tl('Verbinder setzt du bei Bedarf danach mit „Verbinder“ (Taste V).');
    // The cut edge must run along the drawn lines: say so when it does not (the measure comes from the worker)
    const dv = info.dev, tol = dv ? dv.tol : 6, devMax = dv ? Math.max(dv.strayMax >= tol && dv.far >= 3 ? dv.strayMax : 0, ...dv.lines.map((l) => l.max >= tol ? l.max : 0)) : 0;
    if (devMax) {
      const at = (dv.strayMax >= tol && dv.far >= 3 ? dv.strayAt : (dv.lines.find((l) => l.max >= tol) || {}).at) || [];
      msg += ' ' + tl('Achtung: Die Schnittkante weicht stellenweise bis zu {mm} mm von der gezeichneten Linie ab (bei x {x}, y {y}, z {z}). Bitte das Ergebnis prüfen; „Fehler melden“ nimmt die Messung mit in den Bericht.', { mm: devMax >= dv.cap ? fmt(dv.cap, 0) + '+' : fmt(devMax, devMax < 10 ? 1 : 0), x: at[0], y: at[1], z: at[2] });
    }
    noteCutDone(rec, np.length, secs, info);
    status(msg, devMax || info.clash || (info.notes && info.notes.length) || (info.requested && info.pins < info.requested) || info.missing || info.blocked ? 'warn' : 'ok');
  } catch (e) { noteCutFail(rec, e); reportError(e); }
  finally { state.working = false; document.body.classList.remove('is-busy', 'working'); gcParts(); }
}

// A rectangle stub as the preview shows it, in world coordinates, so the cut places it exactly there
function stubAtOf(S) {
  if (!S || !S.place || !S.rect) return null;
  const P = S.place, at = (a, b) => [a * S.u[0] + b * S.v[0], a * S.u[1] + b * S.v[1], a * S.u[2] + b * S.v[2]], c = at(P.c[0], P.c[1]);
  return { p: [S.origin[0] + c[0], S.origin[1] + c[1], S.origin[2] + c[2]], ax: at(P.ax[0], P.ax[1]), w: P.w, h: P.h, sl: !!S.shiftLimited, rl: !!S.rectLimited, oval: !!S.rect.oval };
}
// Selection for the original (cutting and colouring): working mesh, selection and the brush and lasso strokes
export function regionJobBase(p, T, lo) {
  return { lo: lo || meshArrays(p.m), lab: Uint8Array.from(reg.lab), refH: T.refH || 0, band: T.refLen * 2.5, follow: Number($('follow').value) / 100, onlyLasso: reg.ops.length > 0 && reg.ops.every((o) => o.kind === 'lasso' || o.kind === 'brush'), refine: $('snapEdge').checked, openR: T.refLen * OPEN_R, brushExact: true, lassos: reg.ops.filter((o) => o.kind === 'lasso').map((o) => ({ faces: o.faces, pts: o.pts, line: o.line, op: o.op, tube: T.refLen * 3, free: !!o.free, straight: o.straight || false, grp: o.grp >= 0 ? o.grp : -1 })), brushes: reg.ops.filter((o) => o.kind === 'brush').map((o) => ({ faces: o.faces, op: o.op, stamps: o.stamps, r: o.r })),
    // magic wand part of a mixed selection, so the brush edge can be painted again on the original
    wandLab: reg.ops.some((o) => o.kind === 'brush') && reg.ops.some((o) => o.kind === 'wand' || o.kind === 'part') ? (reg.plan && reg.plan.wandLab && reg.plan.wandLab.length === T.nT ? Uint8Array.from(reg.plan.wandLab) : applyOps(T, true)) : null };
}
export function canCut() {
  if (!state.parts.length) return false;
  if (state.mode === 'plane') return true;
  return $('closed').checked ? state.pts.length >= 3 : state.pts.length >= 2;
}

// Wire up event handlers and initial state; called once from app.js
export function setupCut() {
  $('regionCut').onclick = () => {
    const idx = reg.partIdx; const p = state.parts[idx];
    if (reg.pending) { status(tl('Die Auswahl wird noch berechnet, gleich noch einmal „Schnitt ausführen“ drücken.'), 'info'); return; }
    if (!p || !reg.plan || !reg.plan.caps.length) return;
    const types = reg.plan.caps.map((c, i) => capTypeAt(i));
    const opts = types.map((t, i) => (t === 'insert' ? { type: 'insert', ...insOpts(), conn: null } : { type: 'flat', ...capOpts(), stub: stubOn(reg.plan.caps[i], i), conn: null }));
    const plan = reg.plan, T = p.topo;
    // Without an original, exactly the displayed separation line is cut in the worker
    const line0 = lineOpts(), stubAt = plan.caps.map((c) => stubAtOf(c.flush)).filter(Boolean);
    // a part as it was loaded (never cut) holds no pockets of earlier cuts: the check for them is skipped. Every part a
    // cut makes, and every part opened from a project file, is checked
    const job = { kind: 'region', ...regionJobBase(p, T), cutBefore: !p.fromImport, caps: plan.caps.map((c, i) => ({ center: c.center, opt: opts[i] })), line: stubAt.length ? { ...line0, stubAt } : line0,
      // (path tool: the worker splits the triangles along the strokes and plans the cut itself)
      plan: p.hi || reg.ops.some((o) => o.kind === 'lasso' && Array.isArray(o.straight)) ? null : { loops: plan.loops, caps: plan.caps, extra: plan.extra, lab: plan.lab, untangled: plan.untangled, pos: plan.T && plan.T !== T ? plan.T.pos : null } };
    // What an edit of this cut needs afterwards (the selection itself is cleared after the cut)
    const keep = { orig: p, job, plan, line0, capTypes: reg.capTypes.slice(), capStub: reg.capStub.slice() };
    runCut({
      idx, msgBusy: p.hi ? tl('Schneide das Original in voller Auflösung. Das dauert bei Millionen Dreiecken etwa 20 Sekunden, das Fenster bleibt bedienbar …') : tl('Schneide entlang der Trennlinie …'),
      job,
      after: (np) => { state.selected = idx; setPlacing(false, false); clearRegion(); recutBegin({ ...keep, parts: np }); },
      conn: null, connHint: true,
    });
  };
  
  $('applySug').onclick = () => {
    const c = sug.list[sug.sel]; if (!c) return;
    const idx = sug.partIdx;
    runCut({
      idx, msgBusy: tl('Schneide …'),
      job: { kind: 'pick', normal: c.normal, point: c.point, seed: c.seed || c.point },
      // The preview comes from the coarser search mesh: cut again on the working mesh
      after: () => { state.selected = idx + 1; clearSuggestions(); },
      conn: null, connHint: true,
    });
  };
  
  $('cutBtn').onclick = () => {
    const n = planeNormal(), off = planeOffset(), closed = $('closed').checked, gap = Number($('gap').value), view = state.view, pts = state.pts.slice();
    const kind = state.mode === 'plane' ? 'plane' : 'contour';
    runCut({
      idx: state.selected, msgBusy: tl('Schneide …'),
      job: { kind, normal: n, offset: off, view, pts, closed, gap, depth: kind === 'contour' ? contourDepth() : null },
      after: () => { state.pts = []; state.planePins = null; setPlacing(false, false); if (kind === 'contour') contourAfterCut(); },
      conn: null, connHint: true,
    });
  };
}
