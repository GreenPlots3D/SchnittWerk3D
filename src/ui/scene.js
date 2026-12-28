// 3D view: renderer, camera, orbit controls, lights, grid and the world group (Z up)
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { $ } from './context.js';

const viewport = $('viewport');
export const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
viewport.appendChild(renderer.domElement);
export const scene = new THREE.Scene();
export const camera = new THREE.PerspectiveCamera(40, 1, 1, 20000);
camera.up.set(0, 0, 1);
export const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.minDistance = 0.1;
// Clipping planes follow the zoom: the near plane stays a hundredth of the distance to the point looked at, so a
// close look at a large model is not cut off (a fixed 1 mm cut the surface away), and the far plane keeps the
// whole scene in view. Updated only when the distance changed noticeably, so the depth range stays steady.
let clipCount = -1;
function fitClipping() {
  const d = camera.position.distanceTo(controls.target);
  const near = Math.max(0.01, d / 100);
  if (Math.abs(near - camera.near) <= camera.near * 0.02 && world.children.length === clipCount) return;
  clipCount = world.children.length;
  // the far plane reaches past the far side of everything in the world group
  const box = new THREE.Box3().setFromObject(world), far = Math.max(2000, d * 30) + (box.isEmpty() ? 0 : box.getSize(new THREE.Vector3()).length() * 2);
  camera.near = near; camera.far = far; camera.updateProjectionMatrix();
}
scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 1.6));
const sun = new THREE.DirectionalLight(0xffffff, 1.6); sun.position.set(1, -1.5, 2); scene.add(sun);
const sun2 = new THREE.DirectionalLight(0xffffff, 0.5); sun2.position.set(-1, 1, -0.5); scene.add(sun2);
export const world = new THREE.Group(); scene.add(world); // Z up, as in printing
export const grid = new THREE.GridHelper(400, 40, 0x888888, 0x888888);
grid.rotation.x = Math.PI / 2; grid.material.transparent = true; grid.material.opacity = 0.25; scene.add(grid);
export const previewGroup = new THREE.Group(); scene.add(previewGroup);

export function resize() {
  const r = viewport.getBoundingClientRect();
  renderer.setSize(r.width, r.height, false);
  camera.aspect = r.width / Math.max(1, r.height);
  camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(viewport);
// Draw at full frame rate only while something happens (input, camera still gliding, a calculation running, status
// text changing); otherwise a few frames per second are enough to show results that arrive without input. Keeps the
// computer and battery from drawing the same picture 60 times a second.
const IDLE_AFTER_MS = 2000, IDLE_FRAME_MS = 250;
let lastActive = performance.now(), lastFrame = 0;
export function requestRender() { lastActive = performance.now(); }
for (const ev of ['pointerdown', 'pointermove', 'pointerup', 'wheel', 'keydown', 'keyup', 'dragover', 'drop', 'resize']) window.addEventListener(ev, requestRender, { capture: true, passive: true });
new MutationObserver(requestRender).observe(document.body, { attributes: true, attributeFilter: ['class'] });
const statusEl = document.getElementById('status');
if (statusEl) new MutationObserver(requestRender).observe(statusEl, { childList: true, characterData: true, subtree: true });
renderer.setAnimationLoop(() => {
  if (controls.update()) requestRender();
  fitClipping();
  const now = performance.now();
  const busy = document.body.classList.contains('is-busy') || document.body.classList.contains('working');
  if (!busy && now - lastActive > IDLE_AFTER_MS && now - lastFrame < IDLE_FRAME_MS) return;
  lastFrame = now;
  renderer.render(scene, camera);
});