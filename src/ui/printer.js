// Printer profiles and build volume fields. The printer can be picked in the right panel and in the settings
// window (section "Drucker", which also holds the build volume); both selections show the same value.
import { $, status } from './context.js';
import { applyExplode, plateStatus } from './view.js';
import { renderPartList } from './parts.js';
import { openSettings } from './settings.js';
import { tl } from '../i18n.js';

// Printer profiles: a preset fills the build volume fields; editing the fields by hand switches to "Eigene Maße".
// The choice and the custom size are stored locally and also travel with the project file (bvx/bvy/bvz).
const PRINTERS = [
  ['Bambu Lab', [['A1 mini', 180, 180, 180], ['A1', 256, 256, 256], ['P1P / P1S', 256, 256, 256], ['P2S', 256, 256, 256], ['X1 Carbon / X1E', 256, 256, 256], ['H2D (eine Düse)', 325, 320, 325], ['H2S', 340, 320, 340]]],
  ['Prusa', [['MINI+', 180, 180, 180], ['MK4 / MK4S', 250, 210, 220], ['Core One', 250, 220, 270], ['XL', 360, 360, 360]]],
  ['Creality', [['Ender-3 V3 SE', 220, 220, 250], ['K1 / K1C', 220, 220, 250], ['K1 Max', 300, 300, 300]]],
  ['Weitere', [['Elegoo Neptune 4 Pro', 225, 225, 265], ['Anycubic Kobra 3', 250, 250, 260]]],
];
// Model names are not translated, only the note on the H2D
const pname = (n) => (n === 'H2D (eine Düse)' ? tl('H2D (eine Düse)') : n);
const printerList = PRINTERS.flatMap(([brand, list]) => list.map(([n, x, y, z]) => ({ id: brand + ' ' + n, name: brand + ' ' + pname(n), x, y, z })));
const bvNow = () => ['bvx', 'bvy', 'bvz'].map((id) => Number($(id).value));
export function printerSync() {
  const sel = $('printer'), [x, y, z] = bvNow();
  let want = sel.dataset.want || '';
  const fits = (q) => q.x === x && q.y === y && q.z === z;
  if (!printerList.some((q) => q.id === want && fits(q))) want = '';
  for (const s of [sel, $('setPrinter')]) {
    s.value = want;
    s.options[0].textContent = want ? tl('Eigene Maße …') : tl('Eigene Maße ({x} × {y} × {z})', { x, y, z });
  }
}
export function printerSave() {
  try { localStorage.setItem('schnittwerk.printer', JSON.stringify({ id: $('printer').value, bv: bvNow() })); } catch { /* storage unavailable */ }
}

// Wire up event handlers and initial state; called once from app.js
export function setupPrinter() {
  const sel = $('printer'), sel2 = $('setPrinter');
  for (const s of [sel, sel2]) {
    s.append(new Option(tl('Eigene Maße'), ''));
    for (const [brand, list] of PRINTERS) {
      const g = document.createElement('optgroup'); g.label = brand === 'Weitere' ? tl('Weitere') : brand;
      for (const [n, x, y, z] of list) g.append(new Option(`${brand === 'Weitere' ? '' : brand + ' '}${pname(n)} · ${x} × ${y} × ${z}`, brand + ' ' + n));
      s.append(g);
    }
  }
  try {
    const st = JSON.parse(localStorage.getItem('schnittwerk.printer') || 'null');
    if (st && Array.isArray(st.bv) && st.bv.every((v) => v > 0)) { ['bvx', 'bvy', 'bvz'].forEach((id, k) => ($(id).value = st.bv[k])); sel.dataset.want = st.id || ''; }
  } catch { /* storage unavailable */ }
  const pick = (value, inSettings) => {
    const q = printerList.find((p) => p.id === value);
    sel.dataset.want = value;
    if (q) { $('bvx').value = q.x; $('bvy').value = q.y; $('bvz').value = q.z; }
    printerSync(); printerSave(); renderPartList(); applyExplode();
    if (!q) { if (!inSettings) openSettings('printer'); $('bvx').focus(); $('bvx').select(); }
    status(q ? tl('Drucker: {name}, Bauraum {x} × {y} × {z} mm.', q) : tl('Eigene Maße: Bauraum in den Einstellungen unter „Drucker“ eintragen.'), 'info');
  };
  sel.onchange = () => pick(sel.value, false);
  sel2.onchange = () => pick(sel2.value, true);
  printerSync();
  ['bvx', 'bvy', 'bvz'].forEach((id) => ($(id).onchange = () => { printerSync(); printerSave(); renderPartList(); applyExplode(); if ($('explodeMode').value === 'plate' && id !== 'bvz') plateStatus(); }));
}
