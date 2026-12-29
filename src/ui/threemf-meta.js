// Settings files inside a 3MF written by Bambu Studio, OrcaSlicer or PrusaSlicer: names, extruders (filament
// colours) and which parts are helper bodies (modifiers, negative bodies, support blockers) rather than material.
// The geometry itself comes from the 3MF loader; this only reads what the loader ignores.
import { unzipSync } from 'three/addons/libs/fflate.module.js';

const WANT = /^(3D\/3dmodel\.model|Metadata\/(model_settings\.config|project_settings\.config|Slic3r_PE_model\.config|Slic3r_PE\.config))$/;
const text = (u8) => (u8 ? new TextDecoder().decode(u8) : '');
const xml = (s) => new DOMParser().parseFromString(s, 'application/xml');
const meta = (el, key) => { for (const m of el.children) if (m.localName === 'metadata' && m.getAttribute('key') === key) return m.getAttribute('value'); return null; };
const ext = (v) => { const n = parseInt(v, 10); return n >= 1 ? n : null; };
const colourOf = (c) => (typeof c === 'string' && /^#[0-9a-f]{6}/i.test(c.trim()) ? parseInt(c.trim().slice(1, 7), 16) : null);

// Returns null for a file without slicer settings, otherwise:
// { ids: object id of each build item (same order as the loader's items), objs: Map(id -> { name, extruder,
//   parts: [{ keep, extruder, first, last }] }), colour: (extruder number) -> 0xRRGGBB or null }
export function readSlicerMeta(buf) {
  let f;
  try { f = unzipSync(new Uint8Array(buf), { filter: (e) => WANT.test(e.name) }); } catch { return null; }
  const bambu = text(f['Metadata/model_settings.config']), prusa = text(f['Metadata/Slic3r_PE_model.config']);
  if (!bambu && !prusa) return null;
  const ids = [...xml(text(f['3D/3dmodel.model'])).querySelectorAll('build > item')].map((i) => i.getAttribute('objectid'));
  const objs = new Map();
  if (bambu) {
    for (const o of xml(bambu).querySelectorAll('config > object')) {
      const parts = [...o.querySelectorAll(':scope > part')].map((p) => ({ keep: (p.getAttribute('subtype') || 'normal_part') === 'normal_part', extruder: ext(meta(p, 'extruder')) }));
      objs.set(o.getAttribute('id'), { name: meta(o, 'name'), extruder: ext(meta(o, 'extruder')), parts });
    }
  } else {
    for (const o of xml(prusa).querySelectorAll('config > object')) {
      const parts = [...o.querySelectorAll(':scope > volume')].map((v) => ({ keep: (meta(v, 'volume_type') || 'ModelPart') === 'ModelPart', extruder: ext(meta(v, 'extruder')), first: +v.getAttribute('firstid'), last: +v.getAttribute('lastid') }));
      objs.set(o.getAttribute('id'), { name: meta(o, 'name'), extruder: ext(meta(o, 'extruder')), parts });
    }
  }
  // Colour per extruder: Bambu keeps a JSON list, PrusaSlicer an ini line (extruder colour wins over filament colour)
  let fil = [], extr = [];
  const proj = text(f['Metadata/project_settings.config']);
  if (proj) { try { const j = JSON.parse(proj); if (Array.isArray(j.filament_colour)) fil = j.filament_colour; } catch { /* no colours */ } }
  const ini = text(f['Metadata/Slic3r_PE.config']);
  if (ini) {
    const line = (k) => { const m = ini.match(new RegExp('^; ' + k + ' = (.*)$', 'm')); return m ? m[1].split(';') : []; };
    fil = line('filament_colour'); extr = line('extruder_colour');
  }
  return { ids, objs, colour: (e) => (e ? colourOf(extr[e - 1]) ?? colourOf(fil[e - 1]) : null) };
}
