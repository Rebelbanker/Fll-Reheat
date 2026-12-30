// A bare test bed for the reheat plume: the plume on its own over a sky-and-ground backdrop, so the shader can be tuned without loading the
// game. Pictures are taken by tools/plume-lab.mjs. Options in the address: yaw, pitch, dist (camera round the nozzle, degrees and metres),
// reheat (0..1), alt (metres, sets the air pressure), t (clock, seconds), bg=sky|dark|runway, w and h (size), both=0 for one engine.
import {
  BoxGeometry, Color, CylinderGeometry, Mesh, MeshLambertMaterial, PerspectiveCamera, PlaneGeometry, Scene, SphereGeometry, Vector3, WebGLRenderer,
  HemisphereLight, DirectionalLight,
} from 'three';
import { atmosphere } from '../../src/sim/atmosphere';
import { DEFAULT_EXHAUST_RADIUS_M, ReheatPlume } from '../../src/render/reheatPlume';

const q = new URLSearchParams(location.search);
const num = (k: string, d: number) => (q.has(k) ? Number(q.get(k)) : d);
const W = num('w', 1280), H = num('h', 720);
const renderer = new WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(1);
renderer.setSize(W, H);
document.body.appendChild(renderer.domElement);

const scene = new Scene();
const bg = q.get('bg') ?? 'sky';
const skyTop = bg === 'dark' ? '#05070c' : '#6f8fb8';
scene.background = new Color(skyTop);
scene.add(new HemisphereLight('#c3d6ee', '#5d594b', 1.5));
const sun = new DirectionalLight('#fff0d8', 3.1);
sun.position.set(-3, 5, 4);
scene.add(sun);

// A big grey ground and a horizon band, a light cowl round the pipes, and two tailplane-ish boards, so the flame has things to pass in front of and behind.
const ground = new Mesh(new PlaneGeometry(400, 400), new MeshLambertMaterial({ color: bg === 'runway' ? '#3a3b3d' : '#4d5a3c' }));
ground.rotation.x = -Math.PI / 2;
ground.position.y = bg === 'sky' ? -60 : -2.9;
scene.add(ground);
const cowl = new MeshLambertMaterial({ color: '#d9dcdc' });
const R = DEFAULT_EXHAUST_RADIUS_M;
const exits = q.get('both') === '0' ? [0] : [-0.6, 0.6];
exits.forEach((x) => {
  const pipe = new Mesh(new CylinderGeometry(0.76, 0.76, 3, 28, 1, true).rotateX(Math.PI / 2), cowl);
  (pipe.material as MeshLambertMaterial).side = 2;
  pipe.position.set(x, 0, -1.5);
  scene.add(pipe);
});
const fuselage = new Mesh(new BoxGeometry(3.2, 2.2, 8), cowl);
fuselage.position.set(0, 0.2, -5.1);
if (q.get('hull') !== '0') scene.add(fuselage);
const board = new Mesh(new BoxGeometry(3, 0.12, 2.2), cowl);
board.position.set(-3.1, -0.45, -0.4);
if (q.get('hull') !== '0') scene.add(board, board.clone().translateX(6.2));
scene.add(new Mesh(new SphereGeometry(0.0001), cowl));

const reheat = num('reheat', 1);
const delta = atmosphere(num('alt', 0)).delta;
const plumes = exits.map((x, i) => {
  const p = new ReheatPlume(new Vector3(x, 0, 0), R, i + 1);
  scene.add(p.group);
  return p;
});
const t = num('t', 3.1);
plumes.forEach((p) => p.update(reheat, delta, t));
scene.updateMatrixWorld(true);

const camera = new PerspectiveCamera(num('fov', 40), W / H, 0.1, 500);
const yaw = (num('yaw', 90) * Math.PI) / 180, pitch = (num('pitch', 5) * Math.PI) / 180, dist = num('dist', 14);
const look = new Vector3(0, 0, num('lookz', 4));
// yaw 0 = looking at the aircraft's left side, 90 = from dead astern (the plume streaming toward you), 180 = right side
camera.position.set(look.x - Math.cos(yaw) * Math.cos(pitch) * dist * 0, 0, 0);
camera.position.set(Math.sin(yaw - Math.PI / 2) * 0 + Math.cos(yaw) * dist * Math.cos(pitch) * -1 * 0, 0, 0);
camera.position.set(look.x + dist * Math.cos(pitch) * -Math.cos(yaw), look.y + dist * Math.sin(pitch), look.z + dist * Math.cos(pitch) * Math.sin(yaw));
camera.lookAt(look);
camera.updateMatrixWorld(true);
renderer.render(scene, camera);
(window as unknown as { __done: boolean }).__done = true;
