// Reading 3MF files without the DOM, so it can run in the background worker (a 3MF with millions of triangles has a
// model file of hundreds of MB; reading it in the window would freeze the page for a minute).
// Result of parse3MF: one entry per object of the build (an item): { name, color, soup }, soup = triangles as a
// Float32Array (9 numbers per triangle) with all placements applied. Settings files of Bambu Studio, OrcaSlicer and
// PrusaSlicer add names and filament colours and mark helper bodies (modifiers, negative bodies, blockers), which
// are left out; `skipped` counts them. Painted areas, textures and colour groups are not read.
import { unzipSync } from 'three/addons/libs/fflate.module.js';

const LT = 60, GT = 62, SL = 47, DQ = 34, SQ = 39, EQ = 61, DASH = 45;
const isWs = (b) => b === 32 || b === 10 || b === 13 || b === 9;
const latin = (u8, s, e) => { let r = ''; for (let i = s; i < e; i++) r += String.fromCharCode(u8[i]); return r; };

// Decimal number from ASCII bytes [s, e): sign, digits, fraction, exponent
function num(u8, s, e) {
  let i = s, neg = false, v = 0;
  if (u8[i] === 45) { neg = true; i++; } else if (u8[i] === 43) i++;
  while (i < e) { const d = u8[i] - 48; if (d < 0 || d > 9) break; v = v * 10 + d; i++; }
  if (u8[i] === 46) { i++; let f = 0.1; while (i < e) { const d = u8[i] - 48; if (d < 0 || d > 9) break; v += d * f; f *= 0.1; i++; } }
  if (i < e && (u8[i] === 101 || u8[i] === 69)) { const x = +latin(u8, i + 1, e); if (Number.isFinite(x)) v *= 10 ** x; }
  return neg ? -v : v;
}

// Attributes of the tag whose bytes (after the name) are [s, e) as { name: string }
function attrs(u8, s, e) {
  const out = {}; let i = s;
  while (i < e) {
    while (i < e && (isWs(u8[i]) || u8[i] === SL)) i++;
    const ns = i; while (i < e && u8[i] !== EQ && !isWs(u8[i])) i++;
    const ne = i; while (i < e && isWs(u8[i])) i++;
    if (u8[i] !== EQ) { i++; continue; }
    i++; while (i < e && isWs(u8[i])) i++;
    const q = u8[i]; if (q !== DQ && q !== SQ) continue;
    const vs = ++i; while (i < e && u8[i] !== q) i++;
    out[latin(u8, ns, ne)] = unesc(new TextDecoder().decode(u8.subarray(vs, i)));
    i++;
  }
  return out;
}
const ENT = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const unesc = (s) => (s.indexOf('&') < 0 ? s : s.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/gi, (m, k) => {
  const low = k.toLowerCase();
  if (ENT[low]) return ENT[low];
  const code = low[1] === 'x' ? parseInt(low.slice(2), 16) : +low.slice(1);
  return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
}));

// Small XML tree for the settings files (kilobytes): { tag, a: attributes, kids: [] }
export function parseSmallXml(text) {
  const root = { tag: '', a: {}, kids: [] }, stack = [root];
  const re = /<(\/?)([\w:.-]+)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;
  let m;
  while ((m = re.exec(text))) {
    if (m[1]) { if (stack.length > 1) stack.pop(); continue; }
    const a = {}, ar = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g; let q;
    while ((q = ar.exec(m[3]))) a[q[1]] = unesc(q[2] ?? q[3]);
    const el = { tag: m[2], a, kids: [] };
    stack[stack.length - 1].kids.push(el);
    if (!m[4]) stack.push(el);
  }
  return root;
}
const find = (el, tag) => el.kids.filter((k) => k.tag === tag);
const metaOf = (el, key) => { const k = el.kids.find((x) => x.tag === 'metadata' && x.a.key === key); return k ? k.a.value : null; };

// One model file: objects (mesh and components), base materials, build items
function scanModel(u8) {
  const n = u8.length, objects = new Map(), bases = new Map(), items = [];
  let cur = null, grp = null, vx = null, nv = 0, tr = null, nt = 0;
  const grow = (a, need, T) => { if (!a) return new T(Math.max(need, 1024)); if (need <= a.length) return a; const b = new T(Math.max(need, a.length * 2, 1024)); b.set(a); return b; };
  let i = 0;
  while (i < n) {
    i = u8.indexOf(LT, i); if (i < 0) break;
    const c = u8[i + 1];
    if (c === 33 || c === 63) { // <!-- --> or <? ?>
      if (c === 33 && u8[i + 2] === DASH) { let j = i + 4; while (j < n && !(u8[j] === DASH && u8[j + 1] === DASH && u8[j + 2] === GT)) j++; i = j + 3; } else { i = u8.indexOf(GT, i) + 1 || n; }
      continue;
    }
    let j = i + 1, q = 0;
    while (j < n) { const b = u8[j]; if (q) { if (b === q) q = 0; } else if (b === DQ || b === SQ) q = b; else if (b === GT) break; j++; }
    const closing = c === SL, ns = closing ? i + 2 : i + 1;
    let ne = ns; while (ne < j && !isWs(u8[ne]) && u8[ne] !== SL) ne++;
    const len = ne - ns, f = u8[ns];
    // the two frequent tags without building objects
    if (!closing && len === 6 && f === 118 && cur) { // vertex
      let x = 0, y = 0, z = 0, k = ne;
      while (k < j) {
        while (k < j && (isWs(u8[k]) || u8[k] === SL)) k++;
        const nm = u8[k]; k++; while (k < j && u8[k] !== DQ && u8[k] !== SQ) k++;
        const vs = ++k; while (k < j && u8[k] !== DQ && u8[k] !== SQ) k++;
        const v = num(u8, vs, k); k++;
        if (nm === 120) x = v; else if (nm === 121) y = v; else if (nm === 122) z = v;
      }
      vx = grow(vx, nv * 3 + 3, Float64Array); vx[nv * 3] = x; vx[nv * 3 + 1] = y; vx[nv * 3 + 2] = z; nv++;
    } else if (!closing && len === 8 && f === 116 && cur) { // triangle
      let a = 0, b = 0, d = 0, k = ne;
      while (k < j) {
        while (k < j && (isWs(u8[k]) || u8[k] === SL)) k++;
        const ks = k; while (k < j && u8[k] !== EQ && !isWs(u8[k])) k++;
        const ke = k; while (k < j && u8[k] !== DQ && u8[k] !== SQ) k++;
        const vs = ++k; while (k < j && u8[k] !== DQ && u8[k] !== SQ) k++;
        if (ke - ks === 2 && u8[ks] === 118) { const v = num(u8, vs, k); const w = u8[ks + 1]; if (w === 49) a = v; else if (w === 50) b = v; else if (w === 51) d = v; }
        k++;
      }
      tr = grow(tr, nt * 3 + 3, Uint32Array); tr[nt * 3] = a; tr[nt * 3 + 1] = b; tr[nt * 3 + 2] = d; nt++;
    } else {
      const name = latin(u8, ns, ne);
      if (closing) {
        if (name === 'object' && cur) { cur.v = vx ? vx.subarray(0, nv * 3) : null; cur.t = tr ? tr.subarray(0, nt * 3) : null; cur = null; vx = tr = null; nv = nt = 0; }
        else if (name === 'basematerials') grp = null;
      } else if (name === 'object') {
        const a = attrs(u8, ne, j);
        cur = { id: a.id, type: a.type || 'model', name: a.name || '', pid: a.pid, pindex: a.pindex, comps: [], v: null, t: null };
        objects.set(a.id, cur); vx = tr = null; nv = nt = 0;
        if (u8[j - 1] === SL) { cur = null; }
      } else if (name === 'component' && cur) {
        const a = attrs(u8, ne, j); cur.comps.push({ id: a.objectid, path: a['p:path'] || null, tf: a.transform ? a.transform.trim().split(/\s+/).map(Number) : null });
      } else if (name === 'basematerials') { grp = []; bases.set(attrs(u8, ne, j).id, grp); }
      else if (name === 'base' && grp) { const a = attrs(u8, ne, j); const m = /^#?([0-9a-f]{6})/i.exec(a.displaycolor || ''); grp.push(m ? parseInt(m[1], 16) : null); }
      else if (name === 'item') { const a = attrs(u8, ne, j); items.push({ id: a.objectid, path: a['p:path'] || null, tf: a.transform ? a.transform.trim().split(/\s+/).map(Number) : null }); }
    }
    i = j + 1;
  }
  return { objects, bases, items };
}

// 3MF transform "m00 m01 m02 m10 ... m32" (row vectors): apply a first, then b
const ID = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
const ok = (t) => (t && t.length === 12 && t.every(Number.isFinite) ? t : ID);
function mul(a, b) {
  a = ok(a); b = ok(b);
  const r = new Array(12);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) r[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j];
  for (let j = 0; j < 3; j++) r[9 + j] = a[9] * b[j] + a[10] * b[3 + j] + a[11] * b[6 + j] + b[9 + j];
  return r;
}
const det = (m) => m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);

// Triangles of a mesh with the transform applied (a mirroring transform swaps the winding back)
function place(o, m) {
  const V = o.v, T = o.t, nT = T.length / 3, out = new Float32Array(nT * 9), flip = det(m) < 0;
  const nVert = V.length / 3;
  for (let t = 0; t < nT; t++) {
    for (let c = 0; c < 3; c++) {
      const vi = T[t * 3 + (flip && c ? 3 - c : c)];
      if (vi >= nVert) throw new Error('3MF: triangle refers to a missing vertex');
      const x = V[vi * 3], y = V[vi * 3 + 1], z = V[vi * 3 + 2], p = t * 9 + c * 3;
      out[p] = x * m[0] + y * m[3] + z * m[6] + m[9];
      out[p + 1] = x * m[1] + y * m[4] + z * m[7] + m[10];
      out[p + 2] = x * m[2] + y * m[5] + z * m[8] + m[11];
    }
  }
  return out;
}

const HELPER_TYPES = new Set(['support', 'solidsupport', 'surface', 'other']);

export function parse3MF(buf) {
  const files = unzipSync(new Uint8Array(buf), { filter: (e) => /\.model$/i.test(e.name) || /^Metadata\/(model_settings|project_settings|Slic3r_PE_model|Slic3r_PE)\.config$/.test(e.name) });
  const norm = (p) => String(p).replace(/^\/+/, '');
  let rootPath = '3D/3dmodel.model';
  const rels = unzipSync(new Uint8Array(buf), { filter: (e) => e.name === '_rels/.rels' })['_rels/.rels'];
  if (rels) { const m = /Target="([^"]+)"[^>]*Type="[^"]*3dmodel"|Type="[^"]*3dmodel"[^>]*Target="([^"]+)"/.exec(new TextDecoder().decode(rels)); if (m) rootPath = norm(m[1] || m[2]); }
  if (!files[rootPath]) { const k = Object.keys(files).find((x) => /\.model$/i.test(x)); if (!k) throw new Error('3MF: no model file'); rootPath = k; }
  const models = new Map();
  const get = (p) => { p = norm(p); if (!models.has(p)) models.set(p, files[p] ? scanModel(files[p]) : null); return models.get(p); };
  const root = get(rootPath);
  const meta = readSettings(files);
  const build = [];
  const leaves = (path, id, m, top, out, depth) => {
    const md = get(path), o = md && md.objects.get(id);
    if (!o || depth > 16) return;
    if (!top && HELPER_TYPES.has(o.type)) { out.skipped++; return; }
    if (o.v && o.t && o.t.length) out.pieces.push(place(o, m));
    for (const c of o.comps) leaves(c.path || path, c.id, mul(c.tf, m), false, out, depth + 1);
  };
  root.items.forEach((it, idx) => {
    // production extension: the item itself may point into another model file
    const ipath = it.path ? norm(it.path) : rootPath, im = get(ipath), o = im && im.objects.get(it.id);
    if (!o || HELPER_TYPES.has(o.type)) return;
    const out = { pieces: [], skipped: 0 };
    leaves(ipath, it.id, ok(it.tf), true, out, 0);
    let colour = null;
    if (o.pid !== undefined && im.bases.has(o.pid)) colour = im.bases.get(o.pid)[+o.pindex || 0] ?? null;
    build.push({ obj: o, ids: it.id, pieces: out.pieces, skipped: out.skipped, colour, idx });
  });

  for (const k of Object.keys(files)) if (/\.model$/i.test(k)) delete files[k]; // the geometry is read: free the unpacked files
  const items = []; let skipped = 0;
  for (const b of build) {
    let pieces = b.pieces, name = b.obj.name, colour = b.colour, helpers = b.skipped;
    const so = meta && meta.objs.get(b.ids);
    let kept = null;
    if (so && so.parts.length) {
      if (so.parts[0].first !== undefined) {
        // PrusaSlicer: one mesh, the parts are triangle ranges
        if (pieces.length === 1 && so.parts.every((p) => p.last < pieces[0].length / 9)) {
          const a = pieces[0]; kept = so.parts.filter((p) => p.keep);
          pieces = kept.map((p) => a.subarray(p.first * 9, (p.last + 1) * 9)); helpers += so.parts.length - kept.length;
        }
      } else if (so.parts.length === pieces.length && !b.skipped) {
        // Bambu Studio / OrcaSlicer: one mesh per part, in the order of the settings file
        kept = so.parts.filter((p) => p.keep);
        pieces = pieces.filter((_, j) => so.parts[j].keep); helpers += so.parts.length - kept.length;
      }
    }
    skipped += helpers;
    const len = pieces.reduce((s, p) => s + p.length, 0);
    if (len < 9) continue;
    const soup = new Float32Array(len); let off = 0; for (const p of pieces) { soup.set(p, off); off += p.length; }
    if (so && so.name) name = so.name;
    if (colour === null && so && meta) colour = meta.colour((kept && kept.length ? kept[0].extruder : null) || so.extruder);
    items.push({ soup, name: String(name || '').trim().slice(0, 40), color: colour });
  }
  return { items, skipped };
}

// Settings files: names, extruders and which parts are helper bodies; colour per extruder number
function readSettings(files) {
  const txt = (k) => (files[k] ? new TextDecoder().decode(files[k]) : '');
  const bambu = txt('Metadata/model_settings.config'), prusa = txt('Metadata/Slic3r_PE_model.config');
  if (!bambu && !prusa) return null;
  const ext = (v) => { const x = parseInt(v, 10); return x >= 1 ? x : null; };
  const objs = new Map();
  const cfg = parseSmallXml(bambu || prusa).kids.find((k) => k.tag === 'config');
  for (const o of cfg ? find(cfg, 'object') : []) {
    const parts = bambu
      ? find(o, 'part').map((p) => ({ keep: (p.a.subtype || 'normal_part') === 'normal_part', extruder: ext(metaOf(p, 'extruder')) }))
      : find(o, 'volume').map((v) => ({ keep: (metaOf(v, 'volume_type') || 'ModelPart') === 'ModelPart', extruder: ext(metaOf(v, 'extruder')), first: +v.a.firstid, last: +v.a.lastid }));
    objs.set(o.a.id, { name: metaOf(o, 'name'), extruder: ext(metaOf(o, 'extruder')), parts });
  }
  // Colour per extruder: Bambu keeps a JSON list, PrusaSlicer an ini line (extruder colour wins over filament colour)
  let fil = [], extr = [];
  const proj = txt('Metadata/project_settings.config');
  if (proj) { try { const j = JSON.parse(proj); if (Array.isArray(j.filament_colour)) fil = j.filament_colour; } catch { /* no colours */ } }
  const ini = txt('Metadata/Slic3r_PE.config');
  if (ini) {
    const line = (k) => { const m = ini.match(new RegExp('^; ' + k + ' = (.*)$', 'm')); return m ? m[1].split(';') : []; };
    fil = line('filament_colour'); extr = line('extruder_colour');
  }
  const col = (c) => { const m = typeof c === 'string' && /^#([0-9a-f]{6})/i.exec(c.trim()); return m ? parseInt(m[1], 16) : null; };
  return { objs, colour: (e) => (e ? col(extr[e - 1]) ?? col(fil[e - 1]) : null) };
}
