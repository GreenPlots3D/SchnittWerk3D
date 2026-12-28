// See-through view while the stub of a straight cut is being set: the parts turn glassy with bright outlines
// (faces turned to the camera almost clear, faces seen edge-on nearly solid), so the stub inside stays clearly
// visible and the shape of the model can still be read.
import { $, state } from './context.js';
import { requestRender } from './scene.js';
import { rc } from './recut.js';
import { reg } from './region-tool.js';

let on = false;
// Path tool "see-through" switch: the whole model stays glassy while it is on (clicks reach through, see path-glass.js)
export const pathGlass = { on: false };
export const pathGlassWanted = () => pathGlass.on && state.mode === 'region' && reg.tool === 'path';
// The glass view is wanted while the stub fine settings are open on a straight cut with a stub
export function stubGhostWanted() {
  const d = $('cutStubFine');
  return $('cutFace').value === 'plane' && Number($('cutDepth').value) > 0 && !!d && d.open && !d.hidden;
}
function glass(m0) {
  const m = m0.clone();
  m.transparent = true; m.depthWrite = false;
  m.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader.replace('#include <dithering_fragment>', `#include <dithering_fragment>
      float rimF = pow(1.0 - abs(dot(normalize(vNormal), normalize(vViewPosition))), 1.6);
      gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(0.92), rimF * 0.6);
      gl_FragColor.a = mix(0.15, 1.0, rimF);`);
  };
  m.customProgramCacheKey = () => 'stub-ghost';
  return m;
}
// keep: parts that stay solid (after a cut: the cut-off pieces with their stubs, seen through the glassy rest)
export function setStubGhost(want, keep = null) {
  // (also when off: parts brought back by undo may still carry the glass of the view they were saved in)
  for (const p of state.parts) {
    if (!p.mesh) continue;
    const glassy = want && !(keep && keep.includes(p));
    // painted faces are separate meshes above the part: they turn glassy with it (else the colour hides the glass)
    for (const mesh of [p.mesh, ...p.mesh.children.filter((c) => c.userData.paintSlot)]) {
      if (glassy && !mesh.userData.preGhost) { mesh.userData.preGhost = mesh.material; mesh.material = Array.isArray(mesh.material) ? mesh.material.map(glass) : glass(mesh.material); }
      else if (!glassy && mesh.userData.preGhost) { const g = mesh.material; mesh.material = mesh.userData.preGhost; delete mesh.userData.preGhost; for (const x of Array.isArray(g) ? g : [g]) x.dispose(); }
    }
  }
  on = want;
  requestRender();
}

// While the last cut is still editable ("Edit cut") and the stub settings are open: the largest piece (the rest) turns
// glassy, the cut-off pieces stay solid, so the stub and its receptacle can be judged
export function recutGhost() {
  const a = rc.active;
  if (!a || !stubGhostWanted()) return;
  const parts = a.parts.filter((p) => state.parts.includes(p) && p.mesh);
  if (parts.length < 2) return;
  const size = (p) => (p.m && p.m.numTri ? p.m.numTri() : 0), big = parts.reduce((m, p) => (size(p) > size(m) ? p : m), parts[0]);
  setStubGhost(true, parts.filter((p) => p !== big).concat(state.parts.filter((p) => !parts.includes(p))));
}
