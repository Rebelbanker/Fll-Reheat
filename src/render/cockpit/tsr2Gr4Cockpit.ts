import {
  BufferAttribute, BufferGeometry, CircleGeometry, Color, Float32BufferAttribute, Group, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry, Quaternion, Vector3,
  type Material, type Object3D, type Texture,
} from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { loadBinary } from '../../data/binary';
import modelUrl from '../../../content/aircraft/tsr2/gr4-cockpit.glb?url';
import layoutJson from '../../../content/aircraft/tsr2/gr4-cockpit.json';
import { createCanopyGlassMaterial } from './canopyGlass';
import { HeadUpDisplay, TSR2_HUD_DOWN } from './headUp';
import { InstrumentAtlas, type AtlasName } from './instruments';
import { LiveText, clickPad, type PanelFace } from './liveControls';
import { Mfd, MovingMap, type CockpitContext } from './mfd';
import type { CockpitBuild, CockpitEye } from './cockpitBuild';
import { Switchgear, type SwitchSpec } from '../../cockpit/switchgear';
import { SKY_LIGHT } from '../sky';

// The TSR-2 GR.4 front cockpit modelled in Blender (tools/cockpit/build_gr4.py): the real aircraft's windscreen, sloping
// coaming strips and consoles, with an invented 1986 fit in the style of the F-15E and other strike aircraft of the time.
//
// The model file holds everything solid. This file adds what the game draws: the three displays, the dials and lamps
// (InstrumentAtlas), the worded windows (LiveText), the head-up display and the glass, and turns the moving parts.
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
export const GR4_LAYOUT = layoutJson as unknown as { panels: Record<string, PanelSpec>; controls: ControlSpec[]; mask: [number[], number[], number[], number[]][] };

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

/** Load the cockpit model once, before the cockpit is built. If it cannot be read there is no cockpit view. */
export async function preloadGr4Cockpit(maxAnisotropy = 4): Promise<void> {
  if (template) return;
  try {
    const gltf = await new GLTFLoader().parseAsync(await loadBinary(modelUrl, 'TSR-2 GR.4 cockpit'), '');
    gltf.scene.updateMatrixWorld(true);
    gltf.scene.traverse((o) => {
      const mat = (o as Mesh).isMesh ? ((o as Mesh).material as MeshStandardMaterial) : null;
      for (const t of [mat?.map, mat?.normalMap, mat?.roughnessMap, mat?.emissiveMap]) if (t) t.anisotropy = maxAnisotropy;
    });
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
  const atlas = new InstrumentAtlas();
  const atlasLit = new MeshStandardMaterial({ map: atlas.texture, roughness: 0.85, envMapIntensity: 0.3, emissiveMap: atlas.texture, emissive: '#5a5a5a' });
  const atlasGlow = new MeshBasicMaterial({ map: atlas.texture, toneMapped: false });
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
  art.add(...mergeStatic(quads));

  const lamps = new Map<string, LiveText>();
  for (const f of faces.values()) {
    for (const l of f.spec.lamps) {
      const t = new LiveText(f, l.u, l.v, l.w, l.h, l.ppm);
      lamps.set(l.id, t);
      art.add(t.mesh);
    }
  }
  const lamp = (id: string, ...args: Parameters<LiveText['set']>) => lamps.get(id)?.set(...args);

  // ---------------- the three displays ----------------
  const map = new MovingMap();
  const mfdById: Record<string, Mfd> = {
    L: new Mfd('Left display', false, 'TFR', map, 512, true),
    C: new Mfd('Centre display', true, 'MAP', map, 512, false),
    R: new Mfd('Right display', false, 'TGP', map, 512, false),
  };
  const mfds = [mfdById.L!, mfdById.C!, mfdById.R!];
  for (const f of faces.values()) {
    for (const d of f.spec.displays) {
      const mfd = mfdById[d.id]!;
      const scr = new Mesh(new PlaneGeometry(d.screen, d.screen), new MeshBasicMaterial({ map: mfd.texture, toneMapped: false }));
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
    const bombName = (id: string, name: string) => (/ret/.test(id) ? '1000 LB RET' : /^mc-1000/.test(id) ? '1000 LB MC' : name.toUpperCase());
    const missile = b.agMissile && b.trigger === 'ground' ? b.agMissile : null;
    const what = b.trigger !== 'ground' ? 'A/A MISSILE'
      : b.agMissile ? `${b.agMissile.name.toUpperCase()} x${b.agMissile.count}  ${b.agMissile.locked ? 'LOCK' : 'SRCH'}`
        : b.bomb ? `${bombName(b.bomb.id, b.bomb.name)} x${b.bomb.count}` : 'NO A/G STORE';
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
    // The picture is brightened at night, so the warning lights are turned down with the daylight.
    crtGlass.opacity = 0.06 * (1 - 0.95 * night);      // or the floodlight shows as a spot on the displays
    atlasGlow.color.setScalar((1 - 0.6 * night) * Math.max(0.3, dimmer('lt_warn')));
    atlasLit.emissive.set('#5a5a5a').multiplyScalar((1 - 0.5 * night) * dimmer('lt_console'));
    U.uNvis.value = c.cockpitNvis ? 1 : 0;
    if (legends) {
      legends.emissive.copy(c.cockpitNvis ? nvisGreen : amber);
      legends.emissiveIntensity = (c.cockpitNvis ? Math.max(0.85, night * 1.15) : night * 0.95) * dimmer('lt_panel');
    }
    stick.rotation.set(Math.max(-1, Math.min(1, inp.pitch / 0.72)) * 0.26, 0, -inp.roll * 0.22);
    for (const t of throttles) t.rotation.x = 0.42 - inp.throttle * 0.84;
    pedals[0]!.position.z = pedalZ[0]! + inp.yaw * 0.045;
    pedals[1]!.position.z = pedalZ[1]! - inp.yaw * 0.045;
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

  return { root, art, hud, mfds, atlas, pickables, occlusionHull: buildGr4OcclusionHull(), floodScale: 0.22, floodKnob: () => dimmer('lt_flood'), update };
}
