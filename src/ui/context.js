import { tl, locale } from '../i18n.js';
// Shared basics: DOM lookup, number format, global state, geometry kernel handle, status line and busy indicator

export const $ = (id) => document.getElementById(id);
// Tools that place points on the model: the magnetic lasso and the path (straight lines between the points)
export const lassoLike = (t) => t === 'lasso' || t === 'path';
export const PART_COLORS = [0xa9b3c1, 0xe0913a, 0x4fae6a, 0xc45d8f, 0x8c7ad6, 0xd2b641, 0x48b3b3, 0xd66a5a];
export const fmt = (x, d = 1) => (Math.round(x * 10 ** d) / 10 ** d).toLocaleString(locale, { minimumFractionDigits: d, maximumFractionDigits: d });

export let W;
export let wasmBin = null;
export const state = {
  parts: [], // {m, name, color, mesh}
  dowels: [], // {m, count, label}
  // The part the tools work on. It is always set, but only counts as chosen by the user once it was assigned after the
  // model was loaded: until then nothing is highlighted and no pull handle shows (Esc takes the choice back).
  _selected: 0,
  picked: false,
  fresh: false, // right after a cut: the parts it pulled out show their handle until another part is chosen
  get selected() { return this._selected; },
  set selected(v) { this._selected = v; this.picked = true; this.fresh = false; },
  planePins: null, // user-placed connectors for the plane cut {key, pts}
  history: [],
  mode: 'plane',
  view: 'front',
  pts: [],
  nextColor: 0,
  modelCenter: [0, 0, 0],
  modelName: 'modell',
  working: false,
};
export let downloads = null;
// Report internal errors of the geometry library (WebAssembly) in an understandable way
const WASM_ERR = /table index|out of bounds|unreachable|memory access|Aborted\(|null function|function signature mismatch/i;
function isWasmError(e) { return !!e && ((typeof WebAssembly !== 'undefined' && e instanceof WebAssembly.RuntimeError) || e.wasm === true || WASM_ERR.test(e.message || String(e))); }
// Out of memory: the geometry library has a fixed memory limit (a very big model, many large cuts in a row)
const MEM_ERR = /out of memory|memory (allocation|limit)|alloc|typed array length|Maximum memory/i;
export function errText(e) {
  if (e && (e.memory || MEM_ERR.test(e.message || ''))) return tl('Der Arbeitsspeicher reicht für diesen Schritt vermutlich nicht aus ({msg}). Das Modell ist unverändert. Bitte Teile als 3MF sichern, das Fenster neu laden (Strg+R) und den Schritt mit dem Teil noch einmal versuchen, bei sehr großen Modellen vorher in den Einstellungen „Vereinfachen“ verwenden.', { msg: e.raw || e.message || e });
  if (!isWasmError(e)) return e && e.message ? e.message : String(e);
  if (e.inWorker) return tl('Interner Rechenfehler bei der Berechnung im Hintergrund ({msg}). Das Modell ist unverändert, die Hintergrund-Berechnung wurde neu gestartet. Bitte den Schritt noch einmal versuchen, eventuell mit etwas anderer Auswahl.', { msg: e.raw || e.message });
  state.wasmBroken = true;
  return tl('Interner Rechenfehler in der Geometrie-Bibliothek ({msg}). Der letzte Schritt wurde nicht übernommen. Zur Sicherheit bitte die Teile jetzt als 3MF sichern und das Fenster neu laden (Strg+R), bevor du weiterarbeitest.', { msg: e.message || e });
}
// File name part from a model or project name: letters, digits, _ and - only, so a name taken from a file can
// never contain a folder, a drive or characters Windows does not allow
export function safeFileName(s, fallback = 'modell') {
  return String(s ?? '').replace(/[^\w-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || fallback;
}
export function reportError(e) { console.error(e); status(errText(e), 'error'); }
export function workerError(data) { const e = new Error(data.msg); if (data.wasm) { e.wasm = true; e.inWorker = true; e.raw = data.msg; } if (data.memory) e.memory = true; return e; }

// The last few status messages, for the error report (never sent anywhere)
const recent = [];
export function recentMessages() { return recent.slice(); }
export function status(msg, kind = 'info') {
  const el = $('status');
  el.textContent = msg;
  el.dataset.kind = kind;
  if (kind !== 'busy' && !(recent.length && recent[recent.length - 1].msg === msg)) { recent.push({ t: Date.now(), kind, msg: String(msg).slice(0, 600) }); if (recent.length > 6) recent.shift(); }
  // after an error the way to the error report is right there
  if (kind === 'error') {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'linkbtn'; b.dataset.report = '1'; b.textContent = tl('Fehlerbericht kopieren …');
    b.title = tl('Kopiert einen Text über dieses Problem in die Zwischenablage. Es wird nichts gesendet.');
    el.append(' ', b);
  }
}
export function busy(msg, fn) {
  status(msg, 'busy');
  document.body.classList.add('is-busy');
  return new Promise((res) => setTimeout(() => {
    let r;
    try { r = fn(); }
    catch (e) { reportError(e); document.body.classList.remove('is-busy'); res(null); return; }
    if (r && typeof r.then === 'function') {
      // Computation in the background: the window stays responsive, "busy" ends when it is done
      r.then(res, (e) => { reportError(e); res(null); }).finally(() => document.body.classList.remove('is-busy'));
      return;
    }
    document.body.classList.remove('is-busy'); res(r);
  }, 30));
}
export function setWasmBin(v) { wasmBin = v; return v; }
export function setW(v) { W = v; return v; }
export function setDownloads(v) { downloads = v; return v; }

// Wire up event handlers and initial state; called once from app.js
export function setupContext() {
  window.addEventListener('error', (ev) => { if (isWasmError(ev.error || { message: ev.message })) reportError(ev.error || new Error(ev.message)); });
  window.addEventListener('unhandledrejection', (ev) => { if (isWasmError(ev.reason)) reportError(ev.reason); });
}
