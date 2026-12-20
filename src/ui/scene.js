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
renderer.setAnimationLoop(() => { controls.update(); renderer.render(scene, camera); });