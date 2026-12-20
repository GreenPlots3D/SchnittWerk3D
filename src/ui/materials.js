// Material profiles: clearance, shrink and density per material, settings page "Material und Passung"
import { $, fmt, state, status } from './context.js';
import { CONN_TYPES, connChanged, connParams, defaultCapType, effectiveConn, saveConnFields, showConnFields, shownConn, updateConnBox } from './connectors.js';
import { pushConnEdit } from './history.js';
import { renderPartList } from './parts.js';
import { openSettings } from './settings.js';
import { tl } from '../i18n.js';

// The clearance (tolerance) of all connector types, the tapered pin and the insert is stored per material and
// loaded when the material changes. Stored on this computer (app storage), i.e. for all projects.
// Built-in materials start from the PLA defaults plus an offset (rules of thumb, not measured: softer, stringier
// or more shrinking materials get more clearance). Shrink is typical in-plane shrinkage in percent, shown for
// information only; slicers compensate it in their filament settings. Density (g/cm³) feeds the weight estimate
// in the parts list.
const MAT_KEY = 'schnittwerk.passung';
// Group and material names are stored keys; only the group names are translated for display
const MAT_CATALOG = [
  ['PLA', [['PLA', 0, 0.3, 1.24], ['PLA+', 0, 0.3, 1.24], ['PLA Matt', 0.02, 0.3, 1.32], ['PLA Silk', 0.05, 0.3, 1.24], ['PLA-CF', 0.03, 0.2, 1.3], ['PLA-GF', 0.03, 0.2, 1.3]]],
  ['PETG', [['PETG', 0.05, 0.4, 1.27], ['PETG-CF', 0.05, 0.3, 1.3], ['PETG-GF', 0.05, 0.3, 1.35]]],
  ['ABS / ASA', [['ABS', 0.05, 0.7, 1.04], ['ABS-GF', 0.05, 0.5, 1.12], ['ASA', 0.05, 0.6, 1.07], ['ASA-CF', 0.05, 0.4, 1.12], ['HIPS', 0.05, 0.6, 1.04]]],
  ['Technisch', [['PC', 0.07, 0.6, 1.2], ['PC-ABS', 0.06, 0.6, 1.14], ['PA / Nylon', 0.08, 1.2, 1.14], ['PA-CF', 0.05, 0.4, 1.2], ['PA-GF', 0.05, 0.5, 1.3], ['PET-CF', 0.04, 0.3, 1.3], ['PP', 0.1, 1.5, 0.9]]],
  ['Flexibel und Stützmaterial', [['TPU 95A', 0.15, 0.5, 1.21], ['TPU 85A', 0.2, 0.5, 1.2], ['PVA', 0.1, 0.5, 1.23], ['BVOH', 0.1, 0.5, 1.14]]],
];
// Built-in defaults, read from the connector fields once they are initialised (see setupMaterials)
let TOL_BASE = null;
const MAT_INFO = Object.fromEntries(MAT_CATALOG.flatMap(([, list]) => list.map(([n, off, shrink, density]) => [n, { off, shrink, density }])));
function matDefaults(m) { const add = MAT_INFO[m] ? MAT_INFO[m].off : 0; return Object.fromEntries(Object.entries(TOL_BASE).map(([k, v]) => [k, Math.round((v + add) * 100) / 100])); }
function matLoad() { try { return JSON.parse(localStorage.getItem(MAT_KEY) || 'null') || { current: 'PLA', profiles: {} }; } catch { return { current: 'PLA', profiles: {} }; } }
function matStore(d) { try { localStorage.setItem(MAT_KEY, JSON.stringify(d)); } catch { /* without storage: applies only until closing */ } }
function tolSnapshot() { saveConnFields(); return { ...Object.fromEntries(Object.entries(connParams).map(([k, p]) => [k, p.tol])), plug: Number($('plugTol').value), insert: Number($('insTol').value) }; }
function tolApply(t) {
  for (const [k, p] of Object.entries(connParams)) if (Number.isFinite(t[k])) p.tol = t[k];
  if (Number.isFinite(t.plug)) $('plugTol').value = t.plug;
  if (Number.isFinite(t.insert)) $('insTol').value = t.insert;
  showConnFields(shownConn);
}
// Material and clearance belong in the settings, not in the tool. Profiles can be created freely; the tool only
// shows "Material: PLA · Set clearance".
const MAT_BUILTIN = Object.keys(MAT_INFO);
const TOL_ROWS = [['plug', 'Stummel (Schnittart Gerade)'], ['peg', 'Zapfen'], ['square', 'Vierkant-Zapfen'], ['dowel', 'Dübel'], ['magnet', 'Magnete'], ['ball', 'Kugelgelenk'], ['swivel', 'Drehzapfen'], ['insert', 'Einsatz']];
let matData = matLoad();
// Density: own value, else the catalogue value; own materials without a value count as PLA
const matDens = (n = matData.current) => (Number.isFinite(matData.density[n]) ? matData.density[n] : MAT_INFO[n] ? MAT_INFO[n].density : 1.24);
const matShrink = (n = matData.current) => (Number.isFinite(matData.shrink[n]) ? matData.shrink[n] : MAT_INFO[n] ? MAT_INFO[n].shrink : 0);
// keep the old "Custom 1/2" slots only if they were used
const matNames = () => [...new Set([...MAT_BUILTIN, ...Object.keys(matData.profiles)])];
const matTol = (name = matData.current) => ({ ...matDefaults(MAT_BUILTIN.includes(name) ? name : 'PLA'), ...(matData.profiles[name] || {}) });
function matSaveCurrent() { matData.profiles[matData.current] = tolSnapshot(); matStore(matData); matLineUpdate(); if ($('settingsDlg').open && shown) { matListFill(); matDetailBadges(); } }
// Material selection in the header bar, with "Edit clearance ..." and "New material ..."
function matTopFill() {
  const sel = $('matTop'); if (!sel) return;
  const key = matNames().join('|');
  if (sel.dataset.key === key) { if (sel.value !== matData.current) sel.value = matData.current; return; } // do not rebuild on every change
  sel.dataset.key = key; sel.textContent = '';
  const add = (v, t, dis) => { const o = document.createElement('option'); o.value = v; o.textContent = t; if (dis) o.disabled = true; sel.appendChild(o); };
  for (const [grp, list] of MAT_CATALOG) {
    const g = document.createElement('optgroup'); g.label = tl(grp);
    for (const [n] of list) { const o = document.createElement('option'); o.value = n; o.textContent = n; g.appendChild(o); }
    sel.appendChild(g);
  }
  const own = matNames().filter((n) => !MAT_INFO[n]);
  if (own.length) { const g = document.createElement('optgroup'); g.label = tl('Eigene'); for (const n of own) { const o = document.createElement('option'); o.value = n; o.textContent = n; g.appendChild(o); } sel.appendChild(g); }
  add('', '──────────', true); add('__edit', tl('Materialliste und Toleranzen …')); add('__new', tl('Neues Material …'));
  sel.value = matData.current;
}
export function matLineUpdate() {
  matTopFill();
  if ($('matName')) $('matName').textContent = matData.current;
  const t = tolSnapshot(), m = effectiveConn();
  const used = state.mode === 'region' ? defaultCapType() : m;
  const k = used === 'plug' ? 'plug' : used === 'insert' ? 'insert' : CONN_TYPES.includes(used) ? used : null;
  if ($('matName')) $('matName').textContent = matData.current + (k ? tl(', Toleranz {v} mm', { v: fmt(t[k], 2) }) : '');
}
// Density in g/cm³ (typical manufacturer values) of the current material; own profiles count as PLA
export function matDensity() { return { name: matData.current, density: matDens(matData.current) }; }
function matSwitch(next) {
  pushConnEdit();
  matData.profiles[matData.current] = tolSnapshot();
  tolApply(matTol(next));
  matData.current = next; matStore(matData);
  updateConnBox(); connChanged(true); matLineUpdate(); renderPartList();
}
// Settings page "Material und Passung": list of all materials on the left, values of the shown material on the
// right. Showing a material does not activate it; any material can be edited, "Als aktiv wählen" activates it.
let shown = null;
const isOwn = (n) => !MAT_INFO[n] || (!!matData.profiles[n] && JSON.stringify(matData.profiles[n]) !== JSON.stringify(matDefaults(n))) || Number.isFinite(matData.shrink[n]) || Number.isFinite(matData.density[n]);
const shownTol = () => (shown === matData.current ? tolSnapshot() : matTol(shown));
function matPageFill() {
  if (!shown || !matNames().includes(shown)) shown = matData.current;
  matListFill(); matDetailFill();
}
function matListFill() {
  const box = $('setMatList'); if (!box) return;
  const q = $('setMatFind').value.trim().toLowerCase();
  box.textContent = '';
  const item = (n) => {
    const b = document.createElement('button'); b.type = 'button'; b.setAttribute('role', 'option'); b.dataset.mat = n;
    b.setAttribute('aria-selected', String(n === shown));
    if (n === matData.current) { const d = document.createElement('span'); d.className = 'act'; d.title = tl('Aktives Material'); b.append(d); }
    b.append(n);
    const own = isOwn(n), t = document.createElement('span'); t.className = 'tag' + (own ? ' own' : ''); t.textContent = own ? tl('eigener Wert') : tl('Richtwert'); b.append(t);
    b.onclick = () => { shown = n; matPageFill(); };
    b.ondblclick = () => { if (n !== matData.current) { matSwitch(n); status(tl('Aktives Material: {name}.', { name: n }), 'info'); matPageFill(); } };
    return b;
  };
  const group = (label, list) => {
    const hits = list.filter((n) => !q || n.toLowerCase().includes(q) || label.toLowerCase().includes(q));
    if (!hits.length) return;
    const g = document.createElement('div'); g.className = 'grp'; g.textContent = label; box.append(g);
    for (const n of hits) box.append(item(n));
  };
  for (const [g, list] of MAT_CATALOG) group(tl(g), list.map(([n]) => n));
  group(tl('Eigene'), matNames().filter((n) => !MAT_INFO[n]));
  if (!box.children.length) { const e = document.createElement('p'); e.className = 'hint'; e.style.padding = '8px 12px'; e.textContent = tl('Kein Material gefunden.'); box.append(e); }
  const sel = box.querySelector('[aria-selected=true]');
  if (sel && !q) { const top = sel.offsetTop - box.offsetTop; if (top < box.scrollTop || top > box.scrollTop + box.clientHeight - 30) box.scrollTop = Math.max(0, top - box.clientHeight / 2); }
}
function matDetailFill() {
  const n = shown, active = n === matData.current, own = isOwn(n);
  $('setMatTitle').textContent = n;
  $('setMatActive').hidden = !active; $('setMatUse').hidden = active;
  $('setMatOrigin').textContent = own ? tl('eigener Wert') : tl('Richtwert'); $('setMatOrigin').classList.toggle('own', own);
  $('setMatDel').disabled = !!MAT_INFO[n];
  $('setMatDel').title = MAT_INFO[n] ? tl('Mitgelieferte Materialien lassen sich nicht löschen, nur auf Startwerte zurücksetzen') : tl('„{name}“ löschen', { name: n });
  const g = $('setTolGrid'); g.textContent = '';
  const t = shownTol();
  for (const [k, label] of TOL_ROWS) {
    const l = document.createElement('label'); l.htmlFor = 'setTol_' + k; l.textContent = tl(label);
    const inp = document.createElement('input'); inp.type = 'number'; inp.id = 'setTol_' + k; inp.min = '0'; inp.max = '2'; inp.step = '0.05'; inp.value = Number(t[k]).toFixed(2);
    inp.onchange = () => {
      if (shown !== n || !inp.isConnected) return; // field of a previously shown material
      const v = Math.max(0, Math.min(2, Number(inp.value))); if (!Number.isFinite(v)) return;
      inp.value = v.toFixed(2);
      if (n === matData.current) { pushConnEdit(); const cur = tolSnapshot(); cur[k] = v; tolApply(cur); matSaveCurrent(); connChanged(true); }
      else { matData.profiles[n] = { ...matTol(n), [k]: v }; matStore(matData); matListFill(); matDetailBadges(); }
    };
    g.append(l, inp);
  }
  $('setShrink').value = matShrink(n);
  $('setDensity').value = matDens(n);
}
function matDetailBadges() { const own = isOwn(shown); $('setMatOrigin').textContent = own ? tl('eigener Wert') : tl('Richtwert'); $('setMatOrigin').classList.toggle('own', own); }
function matCreate() {
  const name = $('setMatName').value.trim().slice(0, 40);
  if (!name) { $('setMatName').focus(); return; }
  if (matNames().includes(name)) { status(tl('„{name}“ gibt es schon.', { name }), 'warn'); $('setMatName').focus(); return; }
  const from = shown || matData.current;
  matData.profiles[matData.current] = tolSnapshot();
  matData.profiles[name] = { ...shownTol() }; matData.shrink[name] = matShrink(from); matData.density[name] = matDens(from);
  matStore(matData);
  matSwitch(name); shown = name;
  $('setMatName').value = ''; $('setMatNewRow').hidden = true; $('setMatAdd').hidden = false;
  matPageFill(); status(tl('Material „{name}“ angelegt und aktiv. Die Werte stammen von „{from}“, jetzt anpassen.', { name, from }), 'info');
}
function matNewAsk() { $('setMatNewRow').hidden = false; $('setMatAdd').hidden = true; $('setMatName').focus(); }

// Wire up event handlers and initial state; called once from app.js
export function setupMaterials() {
  TOL_BASE = Object.fromEntries([...Object.entries(connParams).map(([k, p]) => [k, p.tol]), ['plug', Number($('plugTol').value)], ['insert', Number($('insTol').value)]]);
  matData.profiles = matData.profiles || {}; matData.shrink = matData.shrink || {}; matData.density = matData.density || {};
  if (!matNames().includes(matData.current)) matData.current = 'PLA';
  tolApply(matTol());
  ['connTol', 'plugTol', 'insTol'].forEach((id) => $(id).addEventListener('change', matSaveCurrent));
  $('matTop').onchange = () => {
    const v = $('matTop').value;
    if (v === '__edit' || v === '__new') { $('matTop').value = matData.current; shown = matData.current; openSettings('material'); if (v === '__new') matNewAsk(); return; }
    if (v && v !== matData.current) { matSwitch(v); status(tl('Aktives Material: {name}.', { name: matData.current }), 'info'); }
  };
  $('settingsDlg').addEventListener('settingsshow', (e) => { if (e.detail === 'material') matPageFill(); });
  $('setMatFind').oninput = () => matListFill();
  $('setMatFind').onkeydown = (e) => { if (e.key === 'Enter') { const b = $('setMatList').querySelector('button'); if (b) b.click(); } };
  $('setShrink').onchange = () => {
    const v = Math.max(0, Math.min(5, Number($('setShrink').value)));
    if (!Number.isFinite(v)) return;
    $('setShrink').value = v; matData.shrink[shown] = v; matStore(matData); matListFill(); matDetailBadges();
  };
  $('setDensity').onchange = () => {
    const v = Math.max(0.5, Math.min(3, Number($('setDensity').value)));
    if (!Number.isFinite(v) || !$('setDensity').value) { $('setDensity').value = matDens(shown); return; }
    $('setDensity').value = v; matData.density[shown] = v; matStore(matData); matListFill(); matDetailBadges();
    if (shown === matData.current) renderPartList();
  };
  $('setMatUse').onclick = () => { matSwitch(shown); status(tl('Aktives Material: {name}.', { name: shown }), 'info'); matPageFill(); };
  $('setMatReset').onclick = () => {
    const n = shown;
    delete matData.profiles[n]; delete matData.shrink[n]; delete matData.density[n];
    if (n === matData.current) { pushConnEdit(); tolApply(matTol()); connChanged(true); matLineUpdate(); renderPartList(); }
    matStore(matData); matPageFill(); status(tl('{name}: Startwerte wiederhergestellt.', { name: n }), 'info');
  };
  $('setMatDel').onclick = () => {
    const gone = shown; if (MAT_INFO[gone]) return;
    delete matData.profiles[gone]; delete matData.shrink[gone]; delete matData.density[gone];
    if (gone === matData.current) { matData.current = 'PLA'; tolApply(matTol()); updateConnBox(); connChanged(true); renderPartList(); }
    matStore(matData); shown = matData.current; matLineUpdate(); matPageFill();
    status(tl('Material „{gone}“ gelöscht, aktiv ist {name}.', { gone, name: matData.current }), 'info');
  };
  $('setMatAdd').onclick = matNewAsk;
  $('setMatNew').onclick = matCreate;
  $('setMatName').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); matCreate(); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); $('setMatName').value = ''; $('setMatNewRow').hidden = true; $('setMatAdd').hidden = false; } };
  $('matOpen').onclick = () => { shown = matData.current; openSettings('material'); };
  matLineUpdate();
}
