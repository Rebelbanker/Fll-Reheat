import {
  AdditiveBlending, BufferAttribute, BufferGeometry, CircleGeometry, Color, Float32BufferAttribute, Group, Matrix4, Mesh, MeshBasicMaterial, MeshPhysicalMaterial, MeshStandardMaterial, PlaneGeometry, Quaternion, Vector3,
  type Material, type Object3D, type Texture,
} from 'three';
import { attribute, float, materialEmissive, mx_noise_float, positionGeometry, positionView, texture, vec3 } from 'three/tsl';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { loadBinary } from '../../data/binary';
import modelUrl from '../../../content/aircraft/tsr2/gr4-cockpit.glb?url';
import layoutJson from '../../../content/aircraft/tsr2/gr4-cockpit.json';
import { createCanopyGlassMaterial } from './canopyGlass';
import { HeadUpDisplay, TSR2_HUD_DOWN } from './headUp';
import { BritishCaption, BritishInstruments } from './britishDials';
import type { AtlasName } from './instruments';
import { clickPad, type PanelFace } from './liveControls';
import { Mfd, MovingMap, type CockpitContext } from './mfd';
import type { CockpitBuild, CockpitEye } from './cockpitBuild';
import { Switchgear, type SwitchSpec } from '../../cockpit/switchgear';
import { SKY_LIGHT } from '../sky';

// The TSR-2 GR.4 front cockpit modelled in Blender (tools/cockpit/build_gr4.py): the real aircraft's windscreen, sloping
// coaming strips and consoles, with an invented 1986 fit in the style of the F-15E and other strike aircraft of the time.
//
// The model file holds everything solid. This file adds what the game draws: the three displays, the dials and lamps
// (BritishInstruments), the worded windows (BritishCaption), the head-up display and the glass, and turns the moving parts.
// Where those go comes from gr4-cockpit.json, written by the same script, so the two never drift apart.
//
// Every switch, knob, button and lever is its own object named ctl_<id> (covers: grd_<id>), with its origin at the pivot.
// Those in LIVE stay separate objects. All the others are joined into one mesh per paint (MovablePart) to save draw calls, and a control that moves
// has only its own points in that mesh rewritten. Where each one stands is kept by Switchgear (cockpit/switchgear.ts). To make another control work a
// system: give it an `action` in tools/cockpit/gr4_layout.py, handle that in app/flightSystems.ts, and report its position there (cockpit()).

interface DialSpec { name: string; u: number; v: number; w: number; h: number; round: boolean; glow: boolean; flange?: boolean }
interface LampSpec { id: string; u: number; v: number; w: number; h: number; ppm: number }
interface DisplaySpec { id: string; u: number; v: number; size: number; screen: number; proud: number }
interface PanelSpec { center: number[]; right: number[]; up: number[]; normal: number[]; w: number; h: number; dials: DialSpec[]; lamps: LampSpec[]; displays: DisplaySpec[] }
export interface ControlSpec {
  id: string; kind: string; panel: string | null; u?: number; v?: number; label: string; action: string | null; states: string[];
  w?: number; h?: number; r?: number; length?: number; axis?: string; pos?: number; angle?: number; angles?: number[];
}
export const GR4_LAYOUT = layoutJson as unknown as { panels: Record<string, PanelSpec>; controls: ControlSpec[]; wrists: { l: number[]; r: number[] }; mask: [number[], number[], number[], number[]][] };

/** Controls that turn with the aircraft's real state. */
const LIVE = ['tfr_master', 'tfr_clearance', 'tfr_ride', 'master_arm', 'trigger_mode', 'bay_doors', 'fuze', 'nav_lights', 'gear_lever', 'flap_lever'] as const;
type LiveId = (typeof LIVE)[number];

/** The model's own silhouette, slightly shrunk, as flat pieces: the world behind them can never be seen, so it is not shaded. */
export function buildGr4OcclusionHull(): Group {
  const pos: number[] = [];
  for (const [a, b, c, d] of GR4_LAYOUT.mask) pos.push(...a, ...b, ...c, ...a, ...c, ...d);
  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute(pos, 3));
  const mesh = new Mesh(geo, new MeshBasicMaterial({ colorWrite: false }));
  mesh.frustumCulled = false;
  const hull = new Group();
  hull.name = 'cockpit-occlusion-hull';
  hull.add(mesh);
  return hull;
}

class Face implements PanelFace {
  readonly right: Vector3;
  readonly up: Vector3;
  readonly normal: Vector3;
  private readonly center: Vector3;
  constructor(readonly spec: PanelSpec) {
    this.right = new Vector3().fromArray(spec.right);
    this.up = new Vector3().fromArray(spec.up);
    this.normal = new Vector3().fromArray(spec.normal);
    this.center = new Vector3().fromArray(spec.center);
  }
  at(u: number, v: number, w = 0): Vector3 {
    return this.center.clone().addScaledVector(this.right, u).addScaledVector(this.up, v).addScaledVector(this.normal, w);
  }
  matrix(u: number, v: number, w: number): Matrix4 {
    return new Matrix4().makeBasis(this.right, this.up, this.normal).setPosition(this.at(u, v, w));
  }
}

let template: Group | null = null;
/** How much of the baked shade is used: the rest stands for sunlight going round inside the cockpit, which was not baked. */
const SHADE = 0.82;

/**
 * The model carries how much of the sky's light reaches each place, worked out in Blender: in the red of the shell's and panels' surface
 * pictures, and in the attribute _ao of everything else (with _rough, the sheen of its paint). Without it, the sky would light the footwells
 * and the undersides of the panels as brightly as the coaming.
 */
function withBakedLight(mat: MeshStandardMaterial, made: Map<string, Material>, geo: BufferGeometry): Material {
  if (mat.name === 'panels' && mat.map) return made.get(mat.name) ?? panelPaint(mat, made);
  if (mat.name !== 'parts' && mat.name !== 'metal' && mat.name !== 'cloth') {
    if (mat.roughnessMap) mat.aoMap = mat.roughnessMap;
    mat.aoMapIntensity = SHADE;
    return mat;
  }
  const own = made.get(mat.name);
  if (own) return own;
  const m = new MeshStandardNodeMaterial();
  m.name = mat.name;
  m.vertexColors = mat.vertexColors;
  if (mat.name === 'metal') m.color.set('#ffe6cc');      // it mirrors only the blue sky; the real one also sees the warm grey cockpit
  m.metalness = mat.metalness;
  m.roughness = mat.roughness;
  m.side = mat.side;
  if (geo.getAttribute('_ao')) m.aoNode = attribute('_ao', 'float').sub(1).mul(SHADE).add(1);
  if (geo.getAttribute('_rough')) m.roughnessNode = attribute('_rough', 'float');
  if (mat.name === 'cloth') {
    // The pilot's suit: a woven grain and faint patches, worked out rather than drawn, so it costs no picture. It fades where it would shimmer.
    const p = positionGeometry;
    const seen = positionView.length();
    const grain = mx_noise_float(p.mul(vec3(520, 520, 340))).mul(float(0.3).sub(seen.mul(0.2)).max(0));
    const patches = mx_noise_float(p.mul(38)).mul(0.14);
    m.colorNode = vec3(grain.add(patches).add(1)); // on top of the vertex colours
  }
  made.set(mat.name, m);
  return m;
}

/** The painted panels. The colour picture's alpha (.5 to 1) says how brightly each point of the lettering is lit at night. */
function panelPaint(mat: MeshStandardMaterial, made: Map<string, Material>): Material {
  const m = new MeshStandardNodeMaterial();
  m.name = mat.name;
  m.map = mat.map;
  m.normalMap = mat.normalMap;
  m.normalScale.copy(mat.normalScale);
  m.aoMap = m.roughnessMap = mat.roughnessMap;
  m.aoMapIntensity = SHADE;
  m.roughness = mat.roughness;
  m.metalness = 0.05;
  m.side = mat.side;
  m.emissive.set('#000000');
  m.emissiveNode = materialEmissive.mul(texture(mat.map!).a.mul(2).sub(1).clamp(0, 1).pow(2.2));
  made.set(mat.name, m);
  return m;
}

/** The cockpit's pictures that Low draws at half size. The painted panels' colour picture is not one of them: it carries the lettering. */
const halved: Texture[] = [];

async function halve(tex: Texture): Promise<void> {
  const full = tex.image as ImageBitmap;
  if (typeof createImageBitmap === 'undefined' || !(full instanceof ImageBitmap)) return;
  tex.image = await createImageBitmap(full, {
    resizeWidth: full.width / 2, resizeHeight: full.height / 2, resizeQuality: 'high', premultiplyAlpha: 'none', colorSpaceConversion: 'none',
  });
  tex.needsUpdate = true;
  full.close();
  halved.push(tex);
}

/** Put the full-size pictures back, when a level above Low is chosen in flight. */
export async function loadFullCockpitPictures(): Promise<void> {
  const list = halved.splice(0);
  if (list.length === 0) return;
  const gltf = await new GLTFLoader().parseAsync(await loadBinary(modelUrl, 'TSR-2 GR.4 cockpit'), '');
  const byName = new Map<string, Texture>();
  gltf.scene.traverse((o) => {
    const mat = (o as Mesh).isMesh ? ((o as Mesh).material as MeshStandardMaterial) : null;
    for (const t of [mat?.map, mat?.normalMap, mat?.roughnessMap]) if (t) byName.set(t.name, t);
  });
  for (const tex of list) {
    const full = byName.get(tex.name);
    if (!full) continue;
    tex.dispose(); // the chip's copy has the old size
    tex.image = full.image;
    tex.needsUpdate = true;
  }
}

/** Load the cockpit model once, before the cockpit is built. If it cannot be read there is no cockpit view. `small` (Low): most pictures at half size, which saves 94 MB on the graphics chip. */
export async function preloadGr4Cockpit(maxAnisotropy = 4, small = false): Promise<void> {
  if (template) return;
  try {
    const gltf = await new GLTFLoader().parseAsync(await loadBinary(modelUrl, 'TSR-2 GR.4 cockpit'), '');
    gltf.scene.updateMatrixWorld(true);
    const made = new Map<string, Material>();
    const toHalve = new Set<Texture>();
    gltf.scene.traverse((o) => {
      const mesh = o as Mesh;
      const mat = mesh.isMesh ? (mesh.material as MeshStandardMaterial) : null;
      if (mat && !mat.name.startsWith('glass')) mesh.material = withBakedLight(mat, made, mesh.geometry);
      for (const t of [mat?.map, mat?.normalMap, mat?.roughnessMap, mat?.emissiveMap]) if (t) t.anisotropy = maxAnisotropy;
      if (small && mat) for (const t of [mat.name === 'panels' ? null : mat.map, mat.normalMap, mat.roughnessMap]) if (t) toHalve.add(t);
    });
    await Promise.all([...toHalve].map(halve));
    template = gltf.scene;
  } catch (err) {
    console.error('Could not load the GR.4 cockpit model, so there is no cockpit view.', err);
  }
}

export const gr4CockpitReady = (): boolean => template !== null;

/** Join still parts that share a paint into one mesh each. */
function mergeStatic(parts: Mesh[]): Mesh[] {
  const byMat = new Map<Material, BufferGeometry[]>();
  for (const m of parts) {
    const mat = m.material as Material;
    const src = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
    src.applyMatrix4(m.matrixWorld);
    byMat.set(mat, [...(byMat.get(mat) ?? []), src]);
  }
  const out: Mesh[] = [];
  for (const [mat, geos] of byMat) {
    const shared = Object.keys(geos[0]!.attributes).filter((n) => geos.every((g) => g.getAttribute(n)));
    for (const g of geos) for (const n of Object.keys(g.attributes)) if (!shared.includes(n)) g.deleteAttribute(n);
    const merged = mergeGeometries(geos, false);
    if (merged) out.push(new Mesh(merged, mat));
  }
  return out;
}

/** One moving control (or its cover) inside the joined meshes: where its points are, and the points as they are when it is at rest. */
interface MovablePart {
  /** Hinge in the cockpit's frame. */
  origin: Vector3;
  /** The control's own axes as modelled. */
  pose: Quaternion;
  pieces: Array<{ geometry: BufferGeometry; start: number; pos: Float32Array; nor: Float32Array | null }>;
  key: string;
}

const X_AXIS = new Vector3(1, 0, 0);
const Y_AXIS = new Vector3(0, 1, 0);

/** All the controls that move but have no object of their own, joined into one mesh per paint. */
class MovableControls {
  readonly meshes: Mesh[] = [];
  private readonly parts = new Map<string, MovablePart>();
  private readonly v = new Vector3();
  private readonly q = new Quaternion();
  private readonly t = new Quaternion();

  constructor(objects: readonly Object3D[]) {
    const byMat = new Map<Material, Array<{ part: MovablePart; geo: BufferGeometry }>>();
    for (const o of objects) {
      const part: MovablePart = { origin: new Vector3(), pose: new Quaternion(), pieces: [], key: '' };
      o.matrixWorld.decompose(part.origin, part.pose, new Vector3());
      const toLocal = new Matrix4().compose(part.origin, part.pose, new Vector3(1, 1, 1)).invert();
      o.traverse((c) => {
        const m = c as Mesh;
        if (!m.isMesh) return;
        const geo = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
        geo.applyMatrix4(new Matrix4().multiplyMatrices(toLocal, m.matrixWorld));
        const mat = m.material as Material;
        byMat.set(mat, [...(byMat.get(mat) ?? []), { part, geo }]);
      });
      this.parts.set(o.name, part);
    }
    for (const [mat, list] of byMat) {
      const names = Object.keys(list[0]!.geo.attributes).filter((n) => list.every((e) => e.geo.getAttribute(n)));
      for (const { geo } of list) for (const n of Object.keys(geo.attributes)) if (!names.includes(n)) geo.deleteAttribute(n);
      const merged = mergeGeometries(list.map((e) => e.geo), false);
      if (!merged) continue;
      // The file may store positions and normals as small whole numbers; the moved ones need plain floats.
      for (const n of ['position', 'normal']) {
        const a = merged.getAttribute(n);
        if (!a) continue;
        const flat = new Float32Array(a.count * 3);
        for (let i = 0; i < a.count; i++) { flat[i * 3] = a.getX(i); flat[i * 3 + 1] = a.getY(i); flat[i * 3 + 2] = a.getZ(i); }
        merged.setAttribute(n, new BufferAttribute(flat, 3));
      }
      let start = 0;
      for (const { part, geo } of list) {
        const count = geo.getAttribute('position').count;
        const cut = (n: string) => (merged.getAttribute(n) ? (merged.getAttribute(n).array as Float32Array).slice(start * 3, (start + count) * 3) : null);
        part.pieces.push({ geometry: merged, start, pos: cut('position')!, nor: cut('normal') });
        start += count;
      }
      const mesh = new Mesh(merged, mat);
      mesh.frustumCulled = false; // its points move, and it spans the whole cockpit anyway
      this.meshes.push(mesh);
    }
  }

  has(name: string): boolean { return this.parts.has(name); }

  /** Put a control at `rest` (its straight-up axes; null: as modelled), turned by `angle` about its hinge or shaft and moved `push` metres into the panel. */
  place(name: string, rest: Quaternion | null, axis: 'x' | 'y', angle: number, push: number, normal: Vector3 | null): void {
    const p = this.parts.get(name);
    if (!p) return;
    const key = `${axis}${angle.toFixed(3)} ${push.toFixed(4)}`;
    if (key === p.key) return;
    p.key = key;
    this.q.copy(rest ?? p.pose).multiply(this.t.setFromAxisAngle(axis === 'x' ? X_AXIS : Y_AXIS, angle));
    const o = p.origin.clone();
    if (normal && push !== 0) o.addScaledVector(normal, -push);
    const v = this.v;
    for (const piece of p.pieces) {
      const pos = piece.geometry.getAttribute('position') as BufferAttribute;
      const nor = piece.nor ? (piece.geometry.getAttribute('normal') as BufferAttribute) : null;
      for (let i = 0; i < piece.pos.length; i += 3) {
        v.set(piece.pos[i]!, piece.pos[i + 1]!, piece.pos[i + 2]!).applyQuaternion(this.q).add(o).toArray(pos.array, piece.start * 3 + i);
        if (nor) v.set(piece.nor![i]!, piece.nor![i + 1]!, piece.nor![i + 2]!).applyQuaternion(this.q).toArray(nor.array, piece.start * 3 + i);
      }
      for (const a of nor ? [pos, nor] : [pos]) {
        a.addUpdateRange(piece.start * 3, piece.pos.length);
        a.needsUpdate = true;
      }
    }
  }
}

/** An arm or a leg of the pilot: two bones from a fixed root (shoulder, hip) to an end that moves with a control. The parts' origins are the two joints. */
class Limb {
  private readonly root: Vector3;
  private readonly joint: Vector3;
  private readonly upperLength: number;
  private readonly lowerLength: number;
  private readonly along = new Vector3();
  private readonly out = new Vector3();
  private readonly a = new Vector3();
  private readonly b = new Vector3();
  private readonly last = new Vector3(NaN, 0, 0);

  constructor(readonly upper: Object3D, readonly lower: Object3D, private readonly end: Vector3) {
    this.root = upper.position.clone();
    this.joint = lower.position.clone();
    this.upperLength = this.joint.distanceTo(this.root);
    this.lowerLength = end.distanceTo(this.joint);
  }

  /** Bring the end to `target`; the joint keeps to the side where it was modelled. If that is out of reach the root comes along (the pilot leans). */
  reach(target: Vector3): void {
    if (this.upperLength === 0 || target.distanceToSquared(this.last) < 1e-8) return;
    this.last.copy(target);
    const { root, joint, end, upper, lower, along, out, a, b } = this;
    along.subVectors(target, root);
    const longest = (this.upperLength + this.lowerLength) * 0.995;
    const reach = Math.min(along.length(), longest);
    along.normalize();
    upper.position.copy(target).addScaledVector(along, -reach);
    out.subVectors(joint, root);
    out.addScaledVector(along, -out.dot(along)).normalize();
    const x = (this.upperLength ** 2 - this.lowerLength ** 2 + reach ** 2) / (2 * reach);
    lower.position.copy(upper.position).addScaledVector(along, x).addScaledVector(out, Math.sqrt(Math.max(0, this.upperLength ** 2 - x ** 2)));
    upper.quaternion.setFromUnitVectors(a.subVectors(joint, root).normalize(), b.subVectors(lower.position, upper.position).normalize());
    lower.quaternion.setFromUnitVectors(a.subVectors(end, joint).normalize(), b.subVectors(target, lower.position).normalize());
  }
}

/** How long an arm stays out of the way after the pointer was last on a control behind it (ms), and how fast it moves (per second). */
const ARM_AWAY_MS = 2500;
const ARM_RATE = 3.5;

/** One arm with its gloved hand, which turns with the lever it holds. It is drawn back while the pointer is on a control that it hides. */
class PilotArm {
  private readonly limb: Limb;
  private readonly wrist: Vector3;
  private readonly target = new Vector3();
  private readonly s1 = new Vector3();
  private readonly s2 = new Vector3();
  private awayUntil = -Infinity;
  private away = 0;
  private then = 0;

  constructor(upper: Object3D, lower: Object3D, private readonly hand: Object3D, wrist: readonly number[]) {
    const w = new Vector3(wrist[0], wrist[1], wrist[2]);
    this.limb = new Limb(upper, lower, w);
    this.wrist = w.clone().sub(hand.position);
    this.home = hand.position.clone();
  }
  private readonly home: Vector3;

  hold(lever: Object3D, now: number): void {
    const dt = Math.min(0.1, Math.max(0, (now - this.then) / 1000));
    this.then = now;
    this.away = Math.min(1, Math.max(0, this.away + (now < this.awayUntil ? dt : -dt) * ARM_RATE));
    const k = this.away * this.away * (3 - 2 * this.away);
    const { hand, limb } = this;
    hand.quaternion.copy(lever.quaternion);
    hand.position.copy(this.home);
    hand.position.y += 0.05 * k;
    hand.position.z += 0.42 * k;
    limb.reach(this.target.copy(this.wrist).applyQuaternion(hand.quaternion).add(hand.position));
    hand.visible = limb.upper.visible = limb.lower.visible = this.away < 1;
  }

  /** Does the arm hide `point` from the eye? Then draw it back for a moment. */
  makeWay(eye: Vector3, point: Vector3, now: number): void {
    if (now < this.awayUntil) { this.awayUntil = now + ARM_AWAY_MS; return; }
    const { upper, lower } = this.limb;
    const grip = this.s1.copy(this.wrist).multiplyScalar(0.55).applyQuaternion(this.hand.quaternion).add(this.hand.position);
    const near = (a: Vector3, b: Vector3): boolean => {
      for (let i = 1; i <= 12; i++) {
        const p = this.s2.lerpVectors(eye, point, i / 14);
        const ab = b.clone().sub(a);
        const t = Math.min(1, Math.max(0, p.clone().sub(a).dot(ab) / ab.lengthSq()));
        if (p.distanceTo(a.clone().addScaledVector(ab, t)) < 0.075) return true;
      }
      return false;
    };
    if (near(upper.position, lower.position) || near(lower.position, this.target) || near(this.target, grip)) this.awayUntil = now + ARM_AWAY_MS;
  }
}

export function buildTsr2Gr4Cockpit(_eye: CockpitEye, _opts: { envMap?: Texture; maxAnisotropy?: number } = {}): CockpitBuild {
  if (!template) throw new Error('The GR.4 cockpit model has not been loaded.');
  const model = template;
  const root = new Group();
  root.name = 'tsr2-gr4-cockpit';
  const art = new Group();
  root.add(art);
  const pickables: Object3D[] = [];
  const faces = new Map(Object.entries(GR4_LAYOUT.panels).map(([k, p]) => [k, new Face(p)] as const));

  // ---------------- the model: moving parts kept, still parts merged, glass given the game's own materials ----------------
  const canopyGlass = createCanopyGlassMaterial('#ffffff');
  // The pane only darkens the view a little. Any light or colour of its own turns milky when the picture is brightened at dusk and night.
  const combiner = new MeshBasicMaterial({ color: '#000000', transparent: true, opacity: 0.02, depthWrite: false });
  // Coated against glare: any smoother and a low sun sits on all three displays as a white spot.
  const crtGlass = new MeshStandardMaterial({ color: '#0a1410', transparent: true, opacity: 0.06, roughness: 0.6, metalness: 0, depthWrite: false, envMapIntensity: 0.25 });
  const glassMats: Record<string, Material> = {
    glass_canopy: canopyGlass.material,
    glass_combiner: combiner,
    glass_crt: crtGlass,
  };
  const glassSun = (dir: Vector3, colour: Color, strength: number, eye: Vector3): void => {
    U.uEye.value.copy(eye);
    U.uSunDir.value.copy(dir);
    U.uSunGlow.value.copy(colour).multiplyScalar(strength);
  };
  const controlById = new Map(GR4_LAYOUT.controls.map((c) => [c.id, c] as const));
  const controlOf = (name: string): ControlSpec | undefined => controlById.get(name.slice(4));
  const moving = new Map<string, Object3D>();
  const still: Mesh[] = [];
  let panelMat: MeshStandardMaterial | null = null;
  const isLive = (n: string) => n.startsWith('mv_') || n === 'grd_master_arm' || (LIVE as readonly string[]).some((id) => n === `ctl_${id}`);
  const movable: Object3D[] = [];
  const collect = (o: Object3D): void => {
    if (isLive(o.name)) {
      const copy = o.clone(true);
      moving.set(o.name, copy);
      art.add(copy);
      return;
    }
    if ((o.name.startsWith('ctl_') || o.name.startsWith('grd_')) && controlOf(o.name)?.panel) {
      movable.push(o);
      return;
    }
    const m = o as Mesh;
    if (m.isMesh) {
      const glass = glassMats[(m.material as Material).name];
      if (glass) {
        const g = new Mesh(m.geometry, glass);
        g.applyMatrix4(m.matrixWorld);
        g.renderOrder = 10;
        art.add(g);
      } else {
        still.push(m);
      }
    }
    for (const c of o.children) collect(c);
  };
  collect(model);
  art.add(...mergeStatic(still));
  const controls = new MovableControls(movable);
  art.add(...controls.meshes);
  art.traverse((o) => {
    const m = o as Mesh;
    if (!m.isMesh || m.renderOrder === 10) return;
    m.castShadow = true;
    m.receiveShadow = true;
    const mat = m.material as MeshStandardMaterial;
    if (mat.name === 'panels') panelMat = mat;
  });
  const legends = panelMat as MeshStandardMaterial | null;
  if (legends) legends.emissiveIntensity = 0;

  const part = (name: string): Object3D => moving.get(name) ?? new Group();
  /** The file shows each control in one position; its panel's axes give the straight-up one. */
  const restOf = (f: Face): Quaternion => new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(f.right, f.normal, f.up.clone().negate()));
  const turner = (name: string, axis: 'x' | 'y') => {
    const o = part(name);
    const c = controlOf(name);
    const f = c?.panel ? faces.get(c.panel) : undefined;
    const rest = f ? restOf(f) : new Quaternion();
    const ax = axis === 'x' ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
    const q = new Quaternion();
    return (angle: number) => { o.quaternion.copy(rest).multiply(q.setFromAxisAngle(ax, angle)); };
  };
  const lever = Object.fromEntries(LIVE.map((id) => [id, turner(`ctl_${id}`, id === 'tfr_clearance' || id === 'tfr_ride' ? 'y' : 'x')])) as Record<LiveId, (a: number) => void>;
  const armGuard = turner('grd_master_arm', 'x');
  /** 1 up, 0 centre, -1 down. */
  const flick = (id: LiveId, pos: number) => lever[id](-pos * 0.42);
  const knob = (id: LiveId, deg: number) => lever[id]((-deg * Math.PI) / 180);

  // ---------------- every other switch, knob, button and breaker ----------------
  const switches = new Switchgear(GR4_LAYOUT.controls as SwitchSpec[]);
  /** The frame's time, for clicks that arrive between frames. */
  let clock = 0;
  const others = GR4_LAYOUT.controls.filter((c) => c.panel && controls.has(`ctl_${c.id}`)).map((c) => ({ id: c.id, face: faces.get(c.panel!)!, rest: restOf(faces.get(c.panel!)!) }));
  const lampRest = new Map<string, Vector3>();
  const moveSwitches = (now: number): void => {
    for (const { id, face, rest } of others) {
      const m = switches.motion(id, now);
      if ('tip' in m) controls.place(`ctl_${id}`, rest, 'x', m.tip, 0, null);
      else if ('turn' in m) controls.place(`ctl_${id}`, rest, 'y', (-m.turn * Math.PI) / 180, 0, null);
      else {
        controls.place(`ctl_${id}`, null, 'x', 0, m.push, face.normal);
        // The lit words on a button go in with it.
        const words = lamps.get(id.replace('btn_', ''));
        if (words && id.startsWith('btn_')) {
          const at = lampRest.get(id) ?? words.mesh.position.clone();
          lampRest.set(id, at);
          words.mesh.position.copy(at).addScaledVector(face.normal, -m.push);
        }
      }
      controls.place(`grd_${id}`, rest, 'x', switches.guardTip(id, now), 0, null);
    }
  };
  /** How bright a lighting knob (0 to 4) makes its lights: 3 is as delivered. */
  const DIMMER = [0, 0.35, 0.68, 1, 1.45];
  const dimmer = (id: string): number => DIMMER[switches.index(id)] ?? 1;

  // ---------------- instruments and lamps drawn by the game ----------------
  const atlas = new BritishInstruments();
  // Matt faces behind coated glass.
  const atlasLit = new MeshPhysicalMaterial({ map: atlas.texture, roughness: 0.95, specularIntensity: 0.25, envMapIntensity: 0.3, emissiveMap: atlas.texture, emissive: '#5a5a5a' });
  const atlasGlow = new MeshBasicMaterial({ map: atlas.texture, toneMapped: false });
  /** What shines by itself besides the dials: the displays and the worded windows. Turned down at night, when the picture is brightened. */
  const shining: MeshBasicMaterial[] = [];
  const quads: Mesh[] = [];
  for (const f of faces.values()) {
    for (const d of f.spec.dials) {
      const g = d.round ? new CircleGeometry(d.w / 2, 40) : new PlaneGeometry(d.w, d.h);
      const [u0, v0, u1, v1] = atlas.uvRect(d.name as AtlasName);
      const uv = g.getAttribute('uv');
      for (let i = 0; i < uv.count; i++) uv.setXY(i, u0 + uv.getX(i) * (u1 - u0), v0 + uv.getY(i) * (v1 - v0));
      const m = new Mesh(g, d.glow ? atlasGlow : atlasLit);
      m.applyMatrix4(f.matrix(d.u, d.v, d.round ? (d.flange ? 0.0058 : 0.004) : 0.0008));
      m.updateMatrixWorld(true);
      quads.push(m);
    }
  }
  const dials = mergeStatic(quads);
  // The cockpit's shade falls on the dials too, or a sun from behind lights them through the seat.
  for (const d of dials) d.receiveShadow = true;
  art.add(...dials);

  // The glass over the round dials, slightly domed: it adds only what it mirrors, a soft arc of sky at the upper edge and a glint of the sun.
  const dialGlass = new MeshStandardMaterial({ color: '#000000', roughness: 0.16, metalness: 0, blending: AdditiveBlending, transparent: true, depthWrite: false, envMapIntensity: 0.5 });
  const panes: Mesh[] = [];
  for (const f of faces.values()) {
    for (const d of f.spec.dials) {
      if (!d.round) continue;
      const g = new CircleGeometry(d.w / 2 - 0.0006, 40);
      const at = g.getAttribute('position');
      const n = g.getAttribute('normal');
      const v = new Vector3();
      for (let i = 0; i < n.count; i++) {
        v.set(at.getX(i), at.getY(i), 0).multiplyScalar(0.55 / (d.w / 2));
        v.z = 1;
        v.normalize();
        n.setXYZ(i, v.x, v.y, v.z);
      }
      const m = new Mesh(g, dialGlass);
      m.applyMatrix4(f.matrix(d.u, d.v, (d.flange ? 0.0058 : 0.004) + 0.0012));
      m.updateMatrixWorld(true);
      panes.push(m);
    }
  }
  const dialPanes = mergeStatic(panes);
  for (const p of dialPanes) { p.receiveShadow = true; p.renderOrder = 5; }
  art.add(...dialPanes);

  const lamps = new Map<string, BritishCaption>();
  for (const f of faces.values()) {
    for (const l of f.spec.lamps) {
      const t = new BritishCaption(f, l.u, l.v, l.w, l.h, l.ppm);
      lamps.set(l.id, t);
      shining.push(t.mesh.material as MeshBasicMaterial);
      art.add(t.mesh);
    }
  }
  const lamp = (id: string, ...args: Parameters<BritishCaption['set']>) => lamps.get(id)?.set(...args);

  // ---------------- the three displays ----------------
  const map = new MovingMap();
  const mfdById: Record<string, Mfd> = {
    L: new Mfd('Left display', false, 'TFR', map, 512, true),
    C: new Mfd('Centre display', true, 'MAP', map, 512, false, true),
    R: new Mfd('Right display', false, 'TGP', map, 512, false),
  };
  const mfds = [mfdById.L!, mfdById.C!, mfdById.R!];
  for (const f of faces.values()) {
    for (const d of f.spec.displays) {
      const mfd = mfdById[d.id]!;
      const scr = new Mesh(new PlaneGeometry(d.screen, d.screen), new MeshBasicMaterial({ map: mfd.texture, toneMapped: false }));
      shining.push(scr.material);
      scr.applyMatrix4(f.matrix(d.u, d.v, 0.0042));
      art.add(scr);
      const buttons = GR4_LAYOUT.controls.filter((c) => c.kind === 'osb' && c.id.startsWith(`osb_${d.id}_`));
      const find = (p: Vector3): number => {
        let best = -1;
        let near = 0.013;
        buttons.forEach((b, i) => {
          const r = Math.hypot(p.x - (b.u! - d.u), p.y - (b.v! - d.v));
          if (r < near) { near = r; best = i; }
        });
        return best;
      };
      const pick = new Mesh(new PlaneGeometry(d.size, d.size), new MeshBasicMaterial({ visible: false }));
      pick.applyMatrix4(f.matrix(d.u, d.v, d.proud + 0.008));
      pick.userData.click = (p: Vector3) => {
        const i = find(p);
        if (i < 0) return null;
        switches.touch(buttons[i]!.id, clock);
        return mfd.press(i);
      };
      pick.userData.isOsb = true;
      pick.userData.hover = (p: Vector3) => { const i = find(p); const t = i >= 0 ? mfd.osbLabel(i) : null; return t ? `${mfd.name}: ${t}` : null; };
      pickables.push(pick);
      root.add(pick);
    }
  }

  // ---------------- click targets: every control answers to the mouse ----------------
  const padSize = (c: ControlSpec): [number, number] => {
    switch (c.kind) {
      case 'push': case 'lamp_push': case 'pad': return [c.w! + 0.003, c.h! + 0.003];
      case 'knob': return [c.r! * 3, c.r! * 3];
      case 'round_push': return [c.r! * 2.8, c.r! * 2.8];
      case 'handwheel': return [c.r! * 2, c.r! * 2];
      case 'lever_wheel': case 'lever_flap': return [0.046, 0.1];
      case 'pull': return [c.w!, 0.05];
      case 'bar_handle': return [0.03, c.length!];
      case 'breaker': return [0.02, 0.02];
      default: return [0.026, 0.032];
    }
  };
  for (const c of GR4_LAYOUT.controls) {
    const f = c.panel ? faces.get(c.panel) : undefined;
    if (!f || c.kind === 'osb') continue;
    const [w, h] = padSize(c);
    const pad = clickPad(f, c.u!, c.v!, w, h, '', c.label);
    pad.userData.click = (p: Vector3): string => {
      const right = p.x >= 0;
      if (c.action === 'do:heading') { switches.press(c.id, clock, right); return right ? 'do:headingRight' : 'do:headingLeft'; }
      if (c.action === 'mcaution') { switches.touch(c.id, clock); atlas.resetMasterCaution(); return 'Master caution reset'; }
      if (c.action) { switches.touch(c.id, clock); return c.action; }
      if (c.id === 'g_reset') atlas.resetTellTales();
      if (c.id === 'cwp_test') atlas.lampTestUntil = clock + 3000;
      return switches.press(c.id, clock, right);
    };
    pad.userData.control = c.id;
    pad.userData.action = c.action;
    pickables.push(pad);
    root.add(pad);
  }

  const hud = new HeadUpDisplay(1024, TSR2_HUD_DOWN);
  root.add(hud.mesh);

  // ---------------- every frame ----------------
  const GREEN = '#6dff8a';
  const RED = '#ff5a4a';
  const DIM = '#8a6a3a';
  /** A lit push button: dark words on green (or amber) when on, dim words on black when off. */
  const lit = (id: string, t: string, on: boolean, onBg = '#42ff82', offText = '#6c8c75') =>
    lamp(id, [{ t, c: on ? '#041409' : offText }], 'center', on ? onBg : '#111914');

  const updateBomber = (b: NonNullable<CockpitContext['bomber']>, now: number) => {
    const t = b.tfr;
    flick('tfr_master', t.switchOn ? 1 : -1);
    knob('tfr_clearance', [-90, -30, 30, 90][t.clearanceIdx] ?? 0);
    knob('tfr_ride', t.ride === 'soft' ? -60 : t.ride === 'hard' ? 60 : 0);
    const flash = Math.floor(now / 300) % 2 === 0;
    const set = `${t.clearanceFt} FT ${t.ride.toUpperCase()}`;
    const lines = t.mode === 'flyup'
      ? [{ t: flash ? 'FLY UP' : '', c: RED }, { t: 'TFR PULL', c: RED }]
      : t.mode === 'on'
        ? [{ t: 'TFR ON', c: GREEN }, { t: set, c: GREEN }]
        : t.mode === 'standby'
          ? [{ t: 'TFR STBY' }, { t: t.reason }]
          : [{ t: 'TFR OFF', c: DIM }, { t: set, c: DIM }];
    lamp('tfr', lines);
    lamp('frontTfr', lines);

    flick('master_arm', b.armed ? 1 : -1);
    armGuard(b.armed ? -1.75 : 0);
    flick('trigger_mode', b.trigger === 'ground' ? 1 : -1);
    const bayOpen = b.bayCommand === 'open' || b.bayDoor > 0.5;
    flick('bay_doors', bayOpen ? 1 : -1);
    flick('fuze', b.fuze === 'delay' ? 1 : -1);
    const bay = b.bayDoor >= 0.98 ? 'BAY OPEN' : b.bayDoor > 0.02 ? 'BAY MOVING' : 'BAY SHUT';
    const missile = b.agMissile && b.trigger === 'ground' ? b.agMissile : null;
    const what = b.trigger !== 'ground' ? 'A/A MISSILE'
      : b.agMissile ? `${b.agMissile.name.toUpperCase()} x${b.agMissile.count}  ${b.agMissile.locked ? 'LOCK' : 'SRCH'}`
        : b.bomb ? `${b.bomb.hud} x${b.bomb.count}` : 'NO A/G STORE';
    lamp('arm', [
      { t: missile ? what : `${what}   RIP ${b.rippleWords}${b.ripple > 1 ? ` @${b.rippleIntervalS}` : ''}`, c: b.trigger === 'ground' ? GREEN : undefined },
      { t: `${b.armed ? 'ARMED' : 'SAFE'}   ${bay}   ${b.fuze === 'delay' ? 'DELAY' : 'INSTANT'}`, c: b.armed ? undefined : DIM },
    ]);
    lit('modeNav', 'NAV', b.masterMode === 'nav');
    lit('modeAa', 'A-A', b.masterMode === 'aa');
    lit('modeAg', 'A-G', b.masterMode === 'ag');
    lit('bayMode', bayOpen ? 'OPEN' : 'AUTO', bayOpen, '#ffb627', '#7ae89a');
    lit('armFront', b.armed ? 'ARMED' : 'SAFE', b.armed, '#ffb627', '#7ae89a');
    const fire = b.anyFire && Math.floor(now / 260) % 2 === 0;
    const n = b.extinguisherCharges;
    lamp('exting', [{ t: b.anyFire ? `FIRE ${n}` : `${n} FULL`, c: b.anyFire ? (fire ? '#ffffff' : '#ff9088') : n > 0 ? '#ffd0c8' : '#706563' }], 'center', b.anyFire ? (fire ? '#ff3a2a' : '#58120e') : '#241412');
  };

  const HUD_BRIGHT = [0.25, 0.45, 0.7, 1, 1.3];
  const stick = part('mv_stick');
  const throttles = [part('mv_throttle_l'), part('mv_throttle_r')];
  const pedals = [part('mv_pedal_l'), part('mv_pedal_r')];
  const pedalZ = pedals.map((p) => p.position.z);
  const boots = ['l', 'r'].map((s) => part(`mv_boot_${s}`));
  const bootHome = boots.map((b) => b.position.clone());
  const legs = ['l', 'r'].map((s, i) => new Limb(part(`mv_thigh_${s}`), part(`mv_shin_${s}`), bootHome[i]!));
  const arms = (['l', 'r'] as const).map((s) => new PilotArm(part(`mv_uarm_${s}`), part(`mv_farm_${s}`), part(`mv_hand_${s}`), GR4_LAYOUT.wrists[s]));
  const compass = part('mv_compass');
  const amber = new Color('#ffad58');
  const nvisGreen = new Color('#38ff86');
  const U = canopyGlass.uniforms;
  let lastAtlas = -1e9;
  let lastMfd = 0;
  let frame = 0;
  const update = (c: CockpitContext) => {
    clock = c.now;
    for (const [id, i] of Object.entries(c.systems?.positions ?? {})) switches.set(id, i);
    moveSwitches(c.now);
    const s = c.s;
    const inp = s.lastInput;
    U.uRain.value = c.rain ?? 0;
    U.uTime.value = c.now * 0.001;
    U.uFlow.value = Math.min(1, s.data.cas / 180);
    U.uFrost.value = s.data.icingSeverity;
    const night = Math.max(SKY_LIGHT.night, SKY_LIGHT.twilight * 0.55);
    U.uNightGlow.value = night;
    dialGlass.envMapIntensity = 0.5 * (1 - 0.85 * night);
    // The picture is brightened at night, so the warning lights are turned down with the daylight.
    crtGlass.opacity = 0.06 * (1 - 0.95 * night);      // or the floodlight shows as a spot on the displays
    atlasGlow.color.setScalar((1 - 0.6 * night) * Math.max(0.3, dimmer('lt_warn')));
    for (const m of shining) m.color.setScalar(1 - 0.45 * night);
    atlasLit.emissive.set('#6a5a48').multiplyScalar((0.16 + 0.34 * night) * dimmer('lt_console'));
    U.uNvis.value = c.cockpitNvis ? 1 : 0;
    if (legends) {
      legends.emissive.copy(c.cockpitNvis ? nvisGreen : amber);
      legends.emissiveIntensity = (c.cockpitNvis ? Math.max(0.85, night * 1.15) : 0.05 + night * 0.9) * dimmer('lt_panel');
    }
    stick.rotation.set(Math.max(-1, Math.min(1, inp.pitch / 0.72)) * 0.26, 0, -inp.roll * 0.22);
    for (const t of throttles) t.rotation.x = 0.42 - inp.throttle * 0.84;
    pedals.forEach((p, i) => {
      const push = (i === 0 ? 1 : -1) * inp.yaw * 0.045;
      p.position.z = pedalZ[i]! + push;
      const boot = boots[i]!;
      boot.position.copy(bootHome[i]!);
      boot.position.z += push;
      legs[i]!.reach(boot.position);
    });
    if (throttles[0]) arms[0]!.hold(throttles[0], c.now);
    arms[1]!.hold(stick, c.now);
    compass.rotation.y = s.data.heading;
    lever.gear_lever(inp.gearDown ? -0.5 : 0.5);
    lever.flap_lever(0.5 - Math.max(0, Math.min(1, s.flapPos)));
    if (c.bomber) updateBomber(c.bomber, c.now);
    const tracking = Boolean(c.avionicsData?.wso.status.targetName && c.avionicsData.wso.status.mode === 'TRACK');
    lit('wsoCue', 'CUE', tracking, '#42ff82', '#7ae89a');
    lit('hudFlir', 'FLIR', Boolean(c.hudFlirOn));
    lit('nvis', c.cockpitNvis ? 'NVIS' : 'DAY', Boolean(c.cockpitNvis));
    const nl = c.navLights ?? 'off';
    flick('nav_lights', nl === 'steady' ? 1 : nl === 'flash' ? 0 : -1);
    lamp('nav', [{ t: nl === 'off' ? 'NAV OFF' : nl === 'flash' ? 'NAV FLASH' : 'NAV STEADY', c: nl === 'off' ? DIM : GREEN }]);
    const cm = c.countermeasures;
    lamp('cmds', cm
      ? [{ t: `CHF ${String(cm.chaff).padStart(2, '0')}    FLR ${String(cm.flare).padStart(2, '0')}`, c: Math.min(cm.chaff, cm.flare) <= 0 ? RED : Math.min(cm.chaff, cm.flare) <= 10 ? '#ffb347' : GREEN }]
      : [{ t: 'CHF --    FLR --', c: DIM }]);
    hud.setBrightness(HUD_BRIGHT[switches.index('hud_brt')] ?? 1);
    hud.draw({ ...c, hudDeclutter: switches.index('hud_dec') });
    frame++;
    if (c.now - lastAtlas > 66) {
      lastAtlas = c.now;
      atlas.draw(c);
    }
    // One display redrawn per frame in turn, so each runs at a third of the frame rate.
    if (c.now - lastMfd > 15) {
      lastMfd = c.now;
      mfds[frame % mfds.length]!.draw(c);
    }
  };

  return { root, art, hud, mfds, atlas, pickables, occlusionHull: buildGr4OcclusionHull(), floodScale: 0.17, bakedLight: true, floodKnob: () => dimmer('lt_flood'), pointAt: (eye, p) => { for (const a of arms) a.makeWay(eye, p, clock); }, setSun: glassSun, update };
}
