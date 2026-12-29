// Worker client: starts the background worker and queues jobs with transferable buffers
import { $, status, wasmBin, workerError } from './context.js';
import { maxTriSetting } from './mesh.js';
import { tl } from '../i18n.js';

// Import large files in the background (Web Worker), so the window does not freeze
let importWorker = null;
export function getWorker() {
  if (importWorker !== null) return importWorker;
  try {
    const src = document.getElementById('worker-src')?.textContent;
    if (!src) throw new Error(tl('kein Worker-Code'));
    importWorker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
  } catch (e) { console.warn('Worker nicht verfügbar', e); importWorker = false; }
  return importWorker;
}
let workerQueue = Promise.resolve();
// Do not let large typed arrays be copied by structured clone (slow with millions of triangles); duplicate them
// quickly and transfer the copy instead. The containers are copied as well, so parts keep their own data.
function packForWorker(v, tr, depth = 0) {
  if (ArrayBuffer.isView(v)) { if (v.byteLength < 1 << 20 || tr.includes(v.buffer)) return v; const c = v.slice(); tr.push(c.buffer); return c; }
  if (!v || typeof v !== 'object' || depth > 4) return v;
  if (Array.isArray(v)) return v.length > 64 ? v : v.map((x) => packForWorker(x, tr, depth + 1));
  if (Object.getPrototypeOf(v) !== Object.prototype) return v;
  const o = {}; for (const k in v) o[k] = packForWorker(v[k], tr, depth + 1); return o;
}
// recycle: end the worker once the job is done. WebAssembly memory never shrinks, so after a large import the worker
// would keep the memory it needed for checking the mesh (with millions of triangles well over a gigabyte); the next
// job starts a fresh worker, which takes a fraction of a second.
export function workerCall(msg, transfer = [], { recycle = false } = {}) {
  transfer = transfer.slice(); msg = packForWorker(msg, transfer);
  if (!getWorker()) return Promise.reject(new Error(tl('Hintergrund-Berechnung ist hier nicht verfügbar.')));
  const run = () => new Promise((resolve, reject) => {
    const w = getWorker();
    if (!w) { reject(new Error(tl('Hintergrund-Berechnung ist hier nicht verfügbar.'))); return; }
    w.onmessage = ({ data }) => {
      if (data.type === 'progress') status(data.msg, 'busy');
      else if (data.type === 'done') { if (recycle && importWorker === w) { w.terminate(); importWorker = null; } resolve(data); }
      else { if (data.wasm) { w.terminate(); if (importWorker === w) importWorker = null; } reject(workerError(data)); }
    };
    w.onerror = (e) => reject(new Error(e.message || tl('Fehler bei der Berechnung im Hintergrund')));
    w.postMessage({ ...msg, wasm: wasmBin }, transfer);
  });
  const pr = workerQueue.then(run, run);
  workerQueue = pr.catch(() => {});
  return pr;
}
// Extra workers with their own queue, so long jobs there never hold up the main queue (building in a connector
// does not wait for a check that is still running). cancel() stops a running job at once (the worker is ended,
// pending jobs fail with Cancelled).
// - side: slide-in check; ended when it has nothing left to do, which frees its memory.
// - seams: the search for shared cut faces between parts; own queue, because it can run for many seconds on
//   models with many parts and building in a connector must not wait for it.
// - checks: trimmed neighbourhood of the cut face and the exact checks on it (jointPrep, jointExact, screwProbe,
//   jointSuggest); kept while the connector tool is open, because it holds the trimmed parts between jobs.
export class Cancelled extends Error {}
function auxWorker(keep) {
  let worker = null, queue = Promise.resolve(), count = 0, gen = 0;
  const rejects = new Set();
  function call(msg, transfer = []) {
    if (!getWorker()) return Promise.reject(new Error(tl('Hintergrund-Berechnung ist hier nicht verfügbar.')));
    transfer = transfer.slice(); msg = packForWorker(msg, transfer);
    count++;
    const g = gen;
    const run = () => new Promise((resolve, reject) => {
      if (g !== gen) { reject(new Cancelled('abgebrochen')); return; }
      if (!worker) {
        try { worker = new Worker(URL.createObjectURL(new Blob([document.getElementById('worker-src').textContent], { type: 'text/javascript' }))); } catch (e) { reject(e); return; }
      }
      const w = worker;
      rejects.add(reject);
      const end = () => { rejects.delete(reject); };
      w.onmessage = ({ data }) => {
        if (data.type === 'progress') status(data.msg, 'busy');
        else if (data.type === 'done') { end(); resolve(data); }
        else { end(); if (data.wasm) { w.terminate(); if (worker === w) worker = null; } reject(workerError(data)); }
      };
      w.onerror = (e) => { end(); reject(new Error(e.message || tl('Fehler bei der Berechnung im Hintergrund'))); };
      w.postMessage({ ...msg, wasm: wasmBin }, transfer);
    });
    const pr = queue.then(run, run).finally(() => { if (--count === 0 && worker && !keep) { worker.terminate(); worker = null; } });
    queue = pr.catch(() => {});
    return pr;
  }
  function cancel() {
    gen++;
    if (!worker && !rejects.size) return false;
    if (worker) { worker.terminate(); worker = null; }
    for (const rej of rejects) rej(new Cancelled('abgebrochen'));
    rejects.clear();
    return true;
  }
  return { call, cancel };
}
const side = auxWorker(false), checks = auxWorker(true), seamsW = auxWorker(false), previewW = auxWorker(false);
export const workerCallSide = side.call, cancelSideJobs = side.cancel;
export const workerCallSeams = seamsW.call;
// Exact preview of a selection on the original: its own worker, ended at once by the next edit
export const workerCallPreview = previewW.call, cancelPreviewJobs = previewW.cancel;
export const workerCallChecks = checks.call, cancelCheckJobs = checks.cancel;
// 3MF: read the objects in the background (soups come back as transferred arrays), then import chosen objects
export function parse3mfInWorker(buf, name) {
  if (!getWorker()) return null;
  return workerCall({ job: 'parse3mf', buf, name }, [buf], { recycle: true });
}
export function importSoupsInWorker(soups, keepParts) {
  if (!getWorker()) return null;
  return workerCall({ soups, keepParts, scale: Number($('scale').value) || 1, maxTri: maxTriSetting() }, soups.map((a) => a.buffer), { recycle: true });
}
export function importInWorker(buf, ext, name) {
  if (!getWorker()) return null;
  return workerCall({ buf, ext, name, scale: Number($('scale').value) || 1, maxTri: maxTriSetting(), split: $('splitBodies').checked }, [buf], { recycle: true });
}