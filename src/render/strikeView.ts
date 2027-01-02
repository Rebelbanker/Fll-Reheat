import { joinParts } from './joinParts';
import { SmokeColumns, type Fire } from './smokeColumns';
import type { SmokeWind } from './smokeWind';
import type { WreckFire, WreckFires } from './wreckFires';
import { GunTracers, hasTracer } from './gunTracers';
import { GROUND_LOD, chooseUnitTier, makeLowMesh, objectSizeM, pixelsAcross, type UnitLodTier } from './unitLod';
import {
  BoxGeometry, CircleGeometry, CylinderGeometry, DoubleSide, Group, Mesh, MeshBasicMaterial, MeshLambertMaterial, type Material, type MeshStandardMaterial, type Object3D, Quaternion, RingGeometry, Vector3,
} from 'three';
import type { BombInFlight, CombatEvent, FlakBurstEvent, GroundTarget, GroundTargetType, NavalProjectile, Strike, Vec3 } from '../sim';
import { toThree } from './frames';
import { makeBomb, type BombMesh } from './bombModel';
import { cloneWeaponModel, openParts } from './weaponModels';
import { PAVED_UP_M, drape, makeCrater, makeDrapedCrater } from './craterMesh';
import { DamageView } from './damageView';
import type { ExplosionPreset } from './explosionFx';
import { makeDetailedGroundMesh } from './models/groundMeshes';
import { loadUnitModel, makeUnitModel, type UnitModel, unitModelUnread } from './unitModels';
import { makeDetailedShipMesh } from './models/shipMeshes';
import { updateShipWakes } from './shipWake';
import { SKY_LIGHT } from './sky';
import { atmoUniforms, planetCurvatureDropM } from './tsl/atmosphereNodes';
import { offsetUnits } from './depthDir';

// What the bombing looks like (build W1): the things on the weapons range, bombs in flight, craters, and the fireballs and smoke. Everything here
// only draws what src/sim/combat/strike.ts decides. Ground targets are boxes and a few simple shapes (they are not supposed to be pretty; they
// have to be told apart from a few kilometres, and they have to look dead afterwards).

/** Where the effects go: the combat view's smoke, glow, and unified documentary explosion system. */
export interface EffectSink {
  glow(p: Vector3, nowS: number, lifeS: number, size: number, intensity: number): void;
  /** `riseMs`: how fast it climbs; the wind takes it along by itself. */
  smoke(p: Vector3, nowS: number, lifeS: number, size: number, shade: number, riseMs?: number): void;
  detonate?(p: Vector3, nowS: number, radiusM: number, water: boolean, onGround: boolean, preset: ExplosionPreset): void;
}

/** The most wrecks of this flight that smoke at once. */
const MAX_COLUMNS = 16;

const mat = (c: string) => new MeshLambertMaterial({ color: c });
const OLIVE = mat('#4f5638');
const OLIVE_DARK = mat('#383d29');
const GREY = mat('#6c7076');
const CONCRETE = mat('#8d8f8b');
const DARK = mat('#1e2022');
const BLACK = mat('#111111');
const CHAR = mat('#1b1a19');
const ASPHALT = mat('#2d2f33');
const SAND = mat('#9b8b63');
const WHITE = new MeshBasicMaterial({ color: '#f1f1ea', side: DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: offsetUnits(-2) });
const RED = new MeshBasicMaterial({ color: '#c9372c', side: DoubleSide, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: offsetUnits(-3) });

const HEADLAMP = new MeshBasicMaterial({ color: '#ffe9b8', toneMapped: false });
const TAIL_LAMP = new MeshBasicMaterial({ color: '#ff2a1c', toneMapped: false });

/** The same paint after a fire: nearly black, with the picture's detail still in it. One for each paint, shared by all that burn. */
const burntPaint = new Map<Material, Material>();
function burnt(paint: Material, ship: boolean): Material {
  let b = burntPaint.get(paint);
  if (!b) {
    b = paint.clone();
    // A ship is scorched, not burnt out: most of her steel is still painted as she goes down.
    if (ship) (b as MeshStandardMaterial).color?.setRGB(0.4, 0.37, 0.35);
    else (b as MeshStandardMaterial).color?.setRGB(0.16, 0.14, 0.13);
    burntPaint.set(paint, b);
  }
  return b;
}

/** The Blender model of a ground vehicle, if it has one (ships have a way of their own). */
const vehicleModel = (t: GroundTargetType): UnitModel | null => (t.kind === 'ship' ? null : makeUnitModel('targets', t.id));

const box = (w: number, h: number, l: number, m: Material, x = 0, y = 0, z = 0): Mesh => {
  const b = new Mesh(new BoxGeometry(w, h, l), m);
  b.position.set(x, y, z);
  return b;
};

/** The lights a Soviet vehicle needs to drive in the dark: two lamps ahead, one red behind. Drawn oversize, like the ships' lights, to show from the air. */
function addDrivingLights(g: Group, t: GroundTargetType): Group {
  const [L, W] = t.sizeM;
  const lights = new Group();
  lights.name = 'driving-lights';
  lights.visible = false;
  for (const [mat, x, z] of [[HEADLAMP, -W * 0.36, -L * 0.52], [HEADLAMP, W * 0.36, -L * 0.52], [TAIL_LAMP, 0, L * 0.52]] as const) {
    const lamp = box(0.45, 0.45, 0.2, mat, x, 1.1, z);
    lamp.userData.isNightLight = true;
    lights.add(lamp);
  }
  g.add(lights);
  return lights;
}

/** A ground target as a group in three.js axes: its length along -z (the nose end), width along x, standing on y = 0. */
export function makeGroundTarget(t: GroundTargetType): Group {
  const ship = makeDetailedShipMesh(t);
  if (ship) return ship;
  const model = vehicleModel(t);
  if (model) {
    model.show(1);
    return model.group;
  }
  const detailed = makeDetailedGroundMesh(t);
  if (detailed) return detailed;
  const [L, W, H] = t.sizeM;
  const g = new Group();
  switch (t.kind) {
    case 'marker': {
      // The bombing circle: concentric rings, white and red, flat on the ground.
      const R = L / 2;
      const rings: Array<[number, number, MeshBasicMaterial]> = [[R * 0.9, R, WHITE], [R * 0.6, R * 0.7, RED], [R * 0.3, R * 0.4, WHITE], [0, R * 0.1, RED]];
      for (const [a, b, m] of rings) {
        const r = new Mesh(b === R * 0.1 ? new CircleGeometry(b, 20) : new RingGeometry(a, b, 40), m);
        r.rotation.x = -Math.PI / 2;
        r.position.y = 0.25;
        g.add(r);
      }
      break;
    }
    case 'vehicle': {
      g.add(box(W, H * 0.5, L * 0.62, OLIVE, 0, H * 0.45, L * 0.18));
      g.add(box(W * 0.95, H * 0.62, L * 0.28, OLIVE_DARK, 0, H * 0.58, -L * 0.34));
      for (const x of [-1, 1]) for (const z of [-0.32, 0.05, 0.36]) {
        const w = new Mesh(new CylinderGeometry(0.5, 0.5, 0.3, 10).rotateZ(Math.PI / 2), BLACK);
        w.position.set(x * (W / 2), 0.5, z * L);
        g.add(w);
      }
      break;
    }
    case 'armour': {
      g.add(box(W, H * 0.45, L * 0.9, OLIVE, 0, H * 0.4, 0));
      g.add(box(W * 0.62, H * 0.32, L * 0.38, OLIVE_DARK, 0, H * 0.78, L * 0.04));
      const barrel = new Mesh(new CylinderGeometry(0.07, 0.07, L * 0.55, 8).rotateX(Math.PI / 2), DARK);
      barrel.position.set(0, H * 0.8, -L * 0.42);
      g.add(barrel);
      for (const x of [-1, 1]) g.add(box(0.7, H * 0.35, L * 0.98, DARK, x * (W / 2 - 0.1), H * 0.18, 0));
      break;
    }
    case 'radar': {
      g.add(box(W, H * 0.7, L, GREY, 0, H * 0.45, 0));
      const mast = new Mesh(new CylinderGeometry(0.12, 0.12, 1.4, 6), DARK);
      mast.position.set(0, H * 0.8 + 0.7, L * 0.1);
      g.add(mast);
      const dish = new Mesh(new CylinderGeometry(1.5, 0.2, 0.25, 14).rotateX(Math.PI / 2), GREY);
      dish.position.set(0, H * 0.8 + 1.7, L * 0.1 - 0.2);
      dish.rotation.y = 0.5;
      g.add(dish);
      break;
    }
    case 'sam': {
      g.add(box(W * 0.9, H * 0.35, L, OLIVE, 0, H * 0.3, 0));
      for (const x of [-1, 1]) {
        const tube = new Mesh(new BoxGeometry(0.45, 0.45, L * 0.85), OLIVE_DARK);
        tube.position.set(x * 0.6, H * 0.62, 0);
        tube.rotation.x = 0.55; // tubes raised, pointing forward-up (-z is forward, so tip them up at the nose end)
        g.add(tube);
      }
      break;
    }
    case 'bunker': {
      g.add(box(W, H * 0.7, L, CONCRETE, 0, H * 0.35, 0));
      g.add(box(W * 0.8, H * 0.35, L * 0.8, SAND, 0, H * 0.82, 0));
      g.add(box(W * 0.3, H * 0.5, 0.4, BLACK, 0, H * 0.28, -L / 2 - 0.05));
      break;
    }
    case 'hangar': {
      // An arched roof along the length: half a cylinder lying on its side, squashed to the right height, with a dark open end.
      // CylinderGeometry stands along y; lay it along z (the hangar's length) with the half-pipe's curve upward.
      const geo = new CylinderGeometry(W / 2, W / 2, L, 20, 1, false, -Math.PI / 2, Math.PI);
      geo.rotateX(Math.PI / 2);
      const roof = new Mesh(geo, GREY);
      roof.scale.set(1, H / (W / 2), 1);
      g.add(roof);
      g.add(box(W * 0.92, H * 0.7, 0.4, BLACK, 0, H * 0.35, -L / 2));
      break;
    }
    case 'runway': {
      // The real runway is there already; only the range's stretch of concrete is drawn here.
      if (L > 500) break;
      g.add(box(W, 0.3, L, ASPHALT, 0, 0.15, 0));
      for (let z = -L / 2 + 6; z < L / 2 - 4; z += 14) g.add(box(0.5, 0.05, 6, WHITE, 0, 0.33, z));
      break;
    }
    case 'spaag': {
      g.add(box(W * 0.9, H * 0.42, L * 0.9, OLIVE, 0, H * 0.38, 0));
      g.add(box(W * 0.65, H * 0.34, L * 0.4, OLIVE_DARK, 0, H * 0.72, 0));
      for (const x of [-0.25, 0.25]) {
        const b = new Mesh(new CylinderGeometry(0.05, 0.05, L * 0.45, 6).rotateX(Math.PI / 2), DARK);
        b.position.set(x, H * 0.82, -L * 0.35);
        b.rotation.x = 0.3;
        g.add(b);
      }
      break;
    }
    case 'infrastructure': {
      g.add(box(W, Math.max(H, 0.5), L, CONCRETE, 0, Math.max(H, 0.5) / 2, 0));
      break;
    }
    case 'ship': {
      g.add(box(W, H * 0.35, L, GREY, 0, H * 0.18, 0));
      g.add(box(W * 0.65, H * 0.45, L * 0.3, DARK, 0, H * 0.5, 0));
      break;
    }
  }
  return g;
}

interface TargetDraw {
  group: Group;
  /** The parts the distance levels swap (build U1): the hull for ships, else the whole group. */
  lodRoot: Object3D;
  /** lodRoot's own parts (the full model), hidden while the merged low mesh shows. */
  fullParts: Object3D[];
  low: Mesh | null;
  /** The Blender model, where this type has one: it picks its own version by size and turns its own aerial. */
  model: UnitModel | null;
  sizeM: number;
  tier: UnitLodTier;
  hull: Object3D | null;
  wake: Object3D | null;
  nightLights: Object3D | null;
  spinners: Object3D[];
  dead: boolean;
  deadAt: number;
  nextSmoke: number;
  nextSpray: number;
  nextPop: number;
  nextSteam: number;
  tilt: number;
  swellPhase: number;
  sinkPitchSign: number;
}
interface BombDraw { group: Group; bomb: BombMesh; retarded: boolean; deployS: number }
interface SplashRing { mesh: Mesh; mat: MeshBasicMaterial; bornAt: number; lifeS: number }

/** A crater of this flight: `z` is the height it lies at, `rim` a sum of the heights round it that shows when the ground is drawn anew. */
interface Hole { x: number; y: number; r: number; z: number; rim: number; mesh: Mesh; paved: boolean }

export class StrikeView {
  readonly group = new Group();
  private strike: Strike | null = null;
  private readonly targets = new Map<string, TargetDraw>();
  private readonly bombs = new Map<string, BombDraw>();
  private craters = 0;
  private readonly craterGroup = new Group();
  private readonly splashes: SplashRing[] = [];
  private readonly tmp = new Vector3();
  private readonly dir = new Vector3();
  private readonly q = new Quaternion();
  private readonly fwd = new Vector3(0, 0, -1);
  private lastCamX = 0;
  private lastCamZ = 0;
  private groundAt: ((x: number, y: number) => number) | null = null;

  /** Provide the terrain elevation sampler so live ground vehicles tilt along local terrain slopes. */
  setGroundAt(fn: ((x: number, y: number) => number) | null): void {
    this.groundAt = fn;
  }

  private drawnLift: ((x: number, y: number) => number) | null = null;

  /** How much higher the drawn ground is than the simulation's at a spot (m): close up it has finer heights. */
  setDrawnLift(fn: (x: number, y: number) => number): void {
    this.drawnLift = fn;
  }

  private drawnGround: ((x: number, y: number) => number) | null = null;

  /** The ground as it is drawn, for the craters that lie on it. */
  setDrawnGround(fn: (x: number, y: number) => number): void {
    this.drawnGround = fn;
  }

  private runwayTop: ((x: number, y: number) => number | null) | null = null;

  /** The height a runway is drawn at (null off the runways), for the holes in it. */
  setRunwayTop(fn: (x: number, y: number) => number | null): void {
    this.runwayTop = fn;
  }

  private curvePos(p: Vector3): Vector3 {
    if (atmoUniforms.curvature.value > 0.5) {
      p.y -= planetCurvatureDropM(p.x - this.lastCamX, p.z - this.lastCamZ, true);
    }
    return p;
  }

  /** Fireballs, debris and smoke columns for what is destroyed (build D1); the same shapes as an aircraft blowing up. */
  private readonly boom: DamageView;

  private columns: SmokeColumns | null = null;
  /** Flames as pictures; null: glowing puffs. */
  flames: WreckFires | null = null;
  private readonly fires: Fire[] = [];
  private laidAt = -1e9;

  constructor(private readonly fx: EffectSink) {
    this.group.add(this.craterGroup, this.gunTracers.mesh, ...this.primers);
    this.boom = new DamageView({
      smoke: (p, t, life, size, shade) => fx.smoke(p, t, life, size, shade),
      vapour: (p, t, life, size, shade) => fx.smoke(p, t, life, size, shade),
      glow: (p, t, life, size, k) => fx.glow(p, t, life, size, k),
    });
  }

  /** Smoke over what was destroyed on this flight. */
  setSmokeWind(wind: SmokeWind, groundAt: (x: number, y: number) => number): void {
    this.columns = new SmokeColumns(MAX_COLUMNS, wind, groundAt);
    this.group.add(this.columns.mesh);
  }

  /** A fire on deck: it heels, trims and goes down with the hull. */
  private deckFire(d: TargetDraw, gt: GroundTarget, heat: number, size: number): WreckFire {
    const at = this.onShip(d, 'at_fire', 0, Math.max(8, gt.type.sizeM[2] * 0.36));
    return { key: d.swellPhase, x: at.x, y: Math.max(at.y, d.group.position.y), z: at.z, size, heat };
  }

  /** A place on a ship's model (fire n, a funnel), moved with the hull; `plainH` above the middle for a ship without one. */
  private onShip(d: TargetDraw, marker: string, n: number, plainH: number): Vector3 {
    const places = d.model?.at(marker) ?? [];
    const at = places.length > 0 ? this.tmp.copy(places[n % places.length]!.at) : this.tmp.set(0, plainH, 0);
    if (d.hull) at.applyEuler(d.hull.rotation).add(d.hull.position);
    return at.applyEuler(d.group.rotation).add(d.group.position);
  }

  /** The nearest fires get their columns; laid again twice a second, as the smoke of a new one still has to spread. */
  private layColumns(nowS: number): void {
    if (!this.columns) return;
    this.columns.update(nowS);
    if (nowS - this.laidAt < 0.5 && nowS >= this.laidAt) return;
    this.laidAt = nowS;
    const far = (f: Fire): number => Math.hypot(f.x - this.lastCamX, f.y + this.lastCamZ);
    this.columns.set(this.fires.sort((a, b) => far(a) - far(b)).slice(0, MAX_COLUMNS).reverse(), nowS);
  }

  /** About how big a fireball a destroyed thing gives (metres across): a hangar the most, a radar van the least. */
  private static fireballM(kind: string): number {
    return kind === 'ship' ? 42
      : kind === 'hangar' ? 26
      : kind === 'infrastructure' ? 20
      : kind === 'bunker' ? 15
      : kind === 'sam' ? 11
      : kind === 'spaag' ? 9
      : kind === 'armour' ? 8
      : kind === 'radar' ? 7
      : 8;
  }

  /** Start drawing a (new) strike system: the range, from scratch. */
  setStrike(strike: Strike): void {
    this.strike = strike;
    for (const t of this.targets.values()) this.group.remove(t.group);
    this.targets.clear();
    for (const b of this.bombs.values()) this.group.remove(b.group);
    this.bombs.clear();
    for (const h of this.holes) if (!h.paved) h.mesh.geometry.dispose();
    this.holes = [];
    this.craterGroup.clear();
    this.craters = 0;
    for (const s of this.splashes) {
      this.group.remove(s.mesh);
      s.mesh.geometry.dispose();
      s.mat.dispose();
    }
    this.splashes.length = 0;
    for (const gt of strike.ground) if (!gt.bridge) this.addTarget(gt); // bridges: bridgeView.ts
  }

  private turnedAt = 0;

  private addTarget(gt: GroundTarget): void {
    if (unitModelUnread('targets', gt.type.id)) {
      // Somebody who joins during the flight: the plain shape is drawn until the model has been read.
      void loadUnitModel('targets', gt.type.id).then((file) => {
        const d = this.targets.get(gt.uid);
        if (!file || !d || d.model || d.dead) return;
        this.group.remove(d.group);
        this.addTarget(gt);
      });
    }
    const vehicle = vehicleModel(gt.type);
    const group = vehicle?.group ?? makeGroundTarget(gt.type);
    const model = vehicle ?? (group.getObjectByName('ship-hull')?.userData.unitModel as UnitModel | undefined) ?? null;
    if (!model) joinParts(group);
    toThree(gt.pos, group.position);
    group.rotation.y = -gt.headingRad;
    this.group.add(group);
    const swellPhase = (gt.pos.x * 0.013 + gt.pos.y * 0.017) % (Math.PI * 2);
    const wake = group.getObjectByName('ship-wake') ?? null;
    if (wake && gt.anchored) wake.visible = false;
    const spinners: Object3D[] = [];
    group.traverse((o) => {
      if (typeof o.userData?.spinRadS === 'number') spinners.push(o);
    });
    // Distance levels (build U1): runways and the bombing circle are flat and huge, so they always keep their full model.
    const hull = group.getObjectByName('ship-hull') ?? null;
    const lodRoot = hull ?? group;
    const nightLights = group.getObjectByName('ship-night-lights') ?? (gt.roadTrack && gt.type.faction === 'soviet' && gt.type.id !== 'naval-infantry' ? addDrivingLights(group, gt.type) : null);
    const fullParts = model ? [] : lodRoot.children.filter((o) => o !== nightLights && o !== wake);
    const lodOn = gt.type.kind !== 'runway' && gt.type.kind !== 'marker';
    const low = lodOn && !model
      ? makeLowMesh(`ground:${gt.type.id}`, lodRoot, (o) => o === nightLights || o === wake || Boolean(o.userData?.isWake) || Boolean(o.userData?.isNightLight))
      : null;
    if (low) lodRoot.add(low);
    this.targets.set(gt.uid, {
      group,
      lodRoot,
      fullParts,
      low,
      model,
      sizeM: model ? Math.max(...gt.type.sizeM) : lodOn ? objectSizeM(lodRoot) : 0,
      tier: 'full',
      hull,
      wake,
      nightLights,
      spinners,
      dead: false,
      deadAt: 0,
      nextSmoke: 0,
      nextSpray: 0,
      nextPop: 0,
      nextSteam: 0,
      tilt: (Math.sin(gt.pos.x * 0.37 + gt.pos.y) * 0.5) * 0.25,
      swellPhase,
      sinkPitchSign: Math.sin(gt.pos.x * 0.11 - gt.pos.y * 0.07) >= 0 ? 1 : -1,
    });
  }

  private kill(d: TargetDraw, type: GroundTargetType, nowS: number): void {
    d.dead = true;
    d.deadAt = nowS;
    if (d.wake) d.wake.visible = false;
    if (d.nightLights) d.nightLights.visible = false;
    d.group.traverse((o) => {
      if ((o as Mesh).isMesh && !o.userData?.isWake && !o.userData?.isNightLight && type.kind !== 'runway') (o as Mesh).material = d.model ? burnt((o as Mesh).material as Material, type.kind === 'ship') : CHAR;
    });
    if (type.kind === 'hangar') d.group.scale.set(1.05, 0.28, 1.05);
    else if (type.kind === 'bunker') d.group.scale.set(1, 0.7, 1);
    else if (type.kind === 'runway') d.group.scale.set(1, 1, 1);
    else if (type.kind === 'ship' && d.hull) {
      // Struck warship begins progressive flooding, listing, and sinking in update() rather than snapping instantly.
      d.hull.position.y = -1.4;
      d.hull.rotation.x = d.sinkPitchSign * 0.025;
      d.hull.rotation.z = (d.tilt >= 0 ? 1 : -1) * 0.12;
      d.nextSteam = nowS + 0.15;
    } else {
      d.group.scale.set(1, d.model ? 0.9 : 0.6, 1); // a model's wheels would turn oval
      d.group.rotation.z = d.tilt;
    }
  }

  private spawnWaterPlume(p: Vector3, nowS: number, scale = 1): void {
    // Tall bright-white sea geyser column + foaming spray collar at waterline (no floating dirt craters on the sea!)
    const colPuffs = Math.round(18 * scale);
    for (let i = 0; i < colPuffs; i++) {
      const f = i / colPuffs;
      const h = (3 + f * 52) * scale;
      const spread = (3.5 + (1 - f) * 10) * scale;
      const size = (6.5 + (1 - f * 0.45) * 9) * scale;
      this.fx.smoke(
        this.tmp.set(p.x + (Math.random() - 0.5) * spread, p.y + h, p.z + (Math.random() - 0.5) * spread),
        nowS + f * 0.14,
        3.2 + Math.random() * 2.4,
        size,
        0.92 + Math.random() * 0.08,
      );
    }
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2 + Math.random() * 0.3;
      const r = (5 + Math.random() * 14) * scale;
      this.fx.smoke(
        this.tmp.set(p.x + Math.cos(a) * r, p.y + 1.5 + Math.random() * 4, p.z + Math.sin(a) * r),
        nowS + 0.05,
        4.0 + Math.random() * 2.5,
        (7 + Math.random() * 5) * scale,
        0.9,
      );
    }
    // Expanding translucent white foam ring on the sea surface
    const mat = new MeshBasicMaterial({
      color: '#e8f5fb',
      transparent: true,
      opacity: 0.72,
      side: DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: offsetUnits(-2),
    });
    const mesh = new Mesh(new RingGeometry(2.5, 6.0, 28).rotateX(-Math.PI / 2), mat);
    mesh.position.set(p.x, p.y + 0.28, p.z);
    mesh.renderOrder = 3;
    this.group.add(mesh);
    this.splashes.push({ mesh, mat, bornAt: nowS, lifeS: 7.5 });
  }

  onEvent(e: CombatEvent, nowS: number): void {
    if (e.kind === 'bombBurst' && e.bomblet && !e.water) {
      const p = toThree(e.pos, new Vector3());
      this.fx.glow(this.tmp.set(p.x, p.y + 1, p.z), nowS, 0.35, 7, 0.8);
      for (let i = 0; i < 4; i++) this.fx.smoke(this.tmp.set(p.x + (Math.random() - 0.5) * 3, p.y + 1 + i * 1.6, p.z + (Math.random() - 0.5) * 3), nowS + i * 0.03, 3 + Math.random() * 2, 5 + Math.random() * 3, 0.4);
    } else if (e.kind === 'bombBurst') {
      const p = toThree(e.pos, new Vector3());
      if (this.fx.detonate) {
        const isWater = Boolean(e.water);
        this.fx.detonate(p, nowS, e.buried ? 22 : 28, isWater, !isWater, isWater ? 'waterSplash' : 'groundBlast');
        if (isWater) this.spawnFoamRing(p, nowS);
      } else if (e.water) {
        // Sea impact: bright brief flash + towering white water geyser plume and spreading foam ring
        for (let i = 0; i < 4; i++) this.fx.glow(this.tmp.set(p.x + (Math.random() - 0.5) * 6, p.y + 2 + i * 2, p.z + (Math.random() - 0.5) * 6), nowS + i * 0.02, 0.45, 16 - i * 2, 0.65);
        this.spawnWaterPlume(p, nowS, e.buried ? 1.15 : 1.0);
      } else {
        // Land impact: fireball, flash, and column of dust and smoke.
        for (let i = 0; i < 8; i++) this.fx.glow(this.tmp.set(p.x + (Math.random() - 0.5) * 10, p.y + 3 + Math.random() * 8, p.z + (Math.random() - 0.5) * 10), nowS + i * 0.03, 0.9, 26 - i * 2, 0.7 + 0.3 * Math.random());
        const n = e.buried ? 22 : 34;
        for (let i = 0; i < n; i++) {
          this.fx.smoke(this.tmp.set(p.x + (Math.random() - 0.5) * 22, p.y + Math.random() * (e.buried ? 16 : 30), p.z + (Math.random() - 0.5) * 22), nowS + i * 0.02, 7 + Math.random() * 6, 9 + Math.random() * 8, 0.42 + Math.random() * 0.25);
        }
      }
    } else if (e.kind === 'bombDud') {
      const p = toThree(e.pos, new Vector3());
      for (let i = 0; i < 8; i++) this.fx.smoke(this.tmp.set(p.x + (Math.random() - 0.5) * 4, p.y + i * 0.8, p.z + (Math.random() - 0.5) * 4), nowS, 4, 5, 0.5);
    } else if (e.kind === 'groundKill') {
      const p = toThree(e.pos, new Vector3());
      const gt = this.strike?.ground.find((g) => g.uid === e.uid);
      const kind = gt?.type.kind ?? 'vehicle';
      if (gt?.bridge) {
        this.bridgeFalls(gt, nowS);
        return;
      }
      if (kind !== 'runway' && kind !== 'marker') {
        const R = StrikeView.fireballM(kind);
        if (this.fx.detonate) {
          const isShip = kind === 'ship';
          this.fx.detonate(p.setY(p.y + (isShip ? 5 : R * 0.22)), nowS, R, false, !isShip, isShip ? 'shipCookoff' : 'groundBlast');
          if (isShip) {
            this.spawnWaterPlume(new Vector3(p.x, 0, p.z), nowS, 1.25);
          }
        } else {
          this.boom.explosion(p.setY(p.y + R * 0.35), nowS, R);
          if (kind === 'ship') this.spawnWaterPlume(new Vector3(p.x, 0, p.z), nowS, 1.35);
        }
      } else {
        for (let i = 0; i < 4; i++) this.fx.glow(this.tmp.set(p.x, p.y + 2 + i, p.z), nowS + i * 0.05, 0.6, 12, 0.8);
      }
    }
  }

  /** Concrete dust along the spans that come down, and the splash under them. */
  private bridgeFalls(gt: GroundTarget, nowS: number): void {
    const len = gt.type.sizeM[0];
    const off = gt.bridge!.gapAtM - len / 2;
    const e = Math.sin(gt.headingRad);
    const n = Math.cos(gt.headingRad);
    const y = gt.pos.z + gt.type.sizeM[2];
    for (let i = 0; i < 26; i++) {
      const s = off + (Math.random() - 0.5) * 40;
      const r = (Math.random() - 0.5) * gt.type.sizeM[1];
      this.fx.smoke(
        this.tmp.set(gt.pos.x + e * s + n * r, y * (1 - i / 40) + gt.pos.z * (i / 40), -(gt.pos.y + n * s - e * r)),
        nowS + i * 0.04, 6 + Math.random() * 5, 7 + Math.random() * 7, 0.5 + Math.random() * 0.25,
      );
    }
    const p = new Vector3(gt.pos.x + e * off, gt.pos.z, -(gt.pos.y + n * off));
    this.spawnWaterPlume(p, nowS + 0.5, 0.5);
  }

  private spawnFoamRing(p: Vector3, nowS: number): void {
    const mat = new MeshBasicMaterial({
      color: '#e8f5fb',
      transparent: true,
      opacity: 0.72,
      side: DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: offsetUnits(-2),
    });
    const mesh = new Mesh(new RingGeometry(2.5, 6.0, 28).rotateX(-Math.PI / 2), mat);
    mesh.position.set(p.x, p.y + 0.28, p.z);
    mesh.renderOrder = 3;
    this.group.add(mesh);
    this.splashes.push({ mesh, mat, bornAt: nowS, lifeS: 7.5 });
  }

  /** `ahead` moves bombs along their velocity to the moment being drawn (seconds, usually a little negative). */
  update(nowS: number, ahead: number, camX = this.lastCamX, camZ = this.lastCamZ, cam?: { pos: Vector3; pxScale: number }): void {
    this.lastCamX = camX;
    this.lastCamZ = camZ;
    const st = this.strike;
    if (!st) return;
    const turnS = Math.min(0.1, Math.max(0, nowS - this.turnedAt));
    this.turnedAt = nowS;
    updateShipWakes(nowS);
    this.fires.length = 0;
    const burning: WreckFire[] = [];
    // Prune any ground objects removed dynamically (e.g., scrambled QRA aircraft vacating the apron)
    const liveGround = new Set<string>(st.ground.map((g) => g.uid));
    for (const [uid, d] of this.targets) {
      if (liveGround.has(uid)) continue;
      this.group.remove(d.group);
      this.targets.delete(uid);
    }
    // Targets: any that fell since the last frame turn black; burning ones smoke.
    const nightOn = SKY_LIGHT.night + SKY_LIGHT.twilight * 0.4 > 0.14;
    for (const gt of st.ground) {
      if (gt.bridge) continue;
      let d = this.targets.get(gt.uid);
      if (!d) {
        this.addTarget(gt);
        d = this.targets.get(gt.uid);
        if (!d) continue;
      }
      if (d.nightLights) d.nightLights.visible = nightOn && !d.dead && (gt.type.kind === 'ship' || Boolean(gt.moving && gt.roadTrack));
      if (gt.destroyed && !d.dead) {
        this.kill(d, gt.type, nowS);
        d.nextPop = nowS + 2 + Math.random() * 3;
      }
      // Keep every target (ships, moving convoys, static SAMs, buildings, parked QRA) anchored onto the curved surface.
      toThree(gt.pos, d.group.position);
      this.curvePos(d.group.position);
      // Live ground vehicles (Soviet & NATO columns plus scooting SAMs): sync heading, terrain slope & motion-gated road/off-road dust.
      const isVehicleKind =
        gt.type.kind === 'armour' ||
        gt.type.kind === 'vehicle' ||
        gt.type.kind === 'spaag' ||
        gt.type.kind === 'sam' ||
        gt.type.kind === 'radar';
      if (isVehicleKind && this.drawnLift && Math.hypot(d.group.position.x - camX, d.group.position.z - camZ) < 6000) {
        d.group.position.y += this.drawnLift(gt.pos.x, gt.pos.y);
      }
      if (!d.dead && isVehicleKind) {
        d.group.rotation.order = 'YXZ';
        d.group.rotation.y = -gt.headingRad;
        const nearCam = Math.hypot(d.group.position.x - camX, d.group.position.z - camZ) <= 15_000;
        // Afloat, or up on a bridge deck, it rides level.
        const onGround = !gt.swimming && this.groundAt !== null && nearCam && gt.pos.z - this.groundAt(gt.pos.x, gt.pos.y) < 0.8;
        if (this.groundAt && onGround) {
          const halfLen = Math.max(1.8, gt.type.sizeM[0] * 0.45);
          const halfWid = Math.max(1.2, gt.type.sizeM[1] * 0.45);
          const sinH = Math.sin(gt.headingRad);
          const cosH = Math.cos(gt.headingRad);
          const hFwd = this.groundAt(gt.pos.x + sinH * halfLen, gt.pos.y + cosH * halfLen);
          const hBack = this.groundAt(gt.pos.x - sinH * halfLen, gt.pos.y - cosH * halfLen);
          const hRight = this.groundAt(gt.pos.x + cosH * halfWid, gt.pos.y - sinH * halfWid);
          const hLeft = this.groundAt(gt.pos.x - cosH * halfWid, gt.pos.y + sinH * halfWid);
          d.group.rotation.x = Math.max(-0.32, Math.min(0.32, Math.atan2(hFwd - hBack, 2 * halfLen)));
          d.group.rotation.z = Math.max(-0.32, Math.min(0.32, Math.atan2(hRight - hLeft, 2 * halfWid)));
        } else {
          d.group.rotation.x = 0;
          d.group.rotation.z = 0;
        }
        const isMoving = gt.moving !== undefined
          ? gt.moving
          : Boolean(gt.mobile || gt.scoot?.active) && (gt.haltedRemainingS ?? 0) <= 0;
        if (isMoving && !gt.swimming && nowS >= d.nextSpray) {
          const offroad = Boolean(gt.offroad);
          d.nextSpray = nowS + (offroad ? 0.55 + Math.random() * 0.5 : 0.9 + Math.random() * 0.9);
          const pos = d.group.position;
          const back = gt.type.sizeM[0] * 0.55;
          const sinH = Math.sin(gt.headingRad);
          const cosH = Math.cos(gt.headingRad);
          // Behind vehicle = (-sinH, +cosH) in Three.js XZ
          this.fx.smoke(
            this.tmp.set(pos.x - sinH * back + (Math.random() - 0.5) * 1.4, pos.y + 1.2 + Math.random() * 0.8, pos.z + cosH * back + (Math.random() - 0.5) * 1.4),
            nowS,
            offroad ? 4.8 + Math.random() * 2.2 : 3.8 + Math.random() * 2.0,
            offroad ? 5.2 + Math.random() * 2.8 : 3.6 + Math.random() * 2.2,
            offroad ? 0.42 + Math.random() * 0.1 : 0.54 + Math.random() * 0.1,
          );
        }
      }
      // 81mm Tucha aerosol smoke screen on struck Soviet armored vehicles: dense light-grey/olive clouds blooming outward
      if (!d.dead && (gt.smokeRemainingS ?? 0) > 0 && nowS >= d.nextSmoke) {
        d.nextSmoke = nowS + 0.35 + Math.random() * 0.15;
        const pos = d.group.position;
        this.fx.smoke(
          this.tmp.set(pos.x + (Math.random() - 0.5) * 16, pos.y + 2.5 + Math.random() * 3.5, pos.z + (Math.random() - 0.5) * 16),
          nowS,
          8.5 + Math.random() * 3.5,
          9.5 + Math.random() * 4.5,
          0.72 + Math.random() * 0.14,
        );
      }
      // Subtle North Atlantic swell pitch/roll/heave on live ships + progressive battle-damage list & deeper draft.
      if (!d.dead && gt.type.kind === 'ship' && d.hull) {
        if (d.wake) d.wake.visible = !gt.anchored;
        d.group.rotation.y = -gt.headingRad;
        const L = gt.type.sizeM[0];
        const scale = Math.min(1.0, 140 / Math.max(L, 70));
        const p = d.swellPhase;
        const dmg = Math.max(0, Math.min(1, gt.damage));
        const dmgList = dmg > 0.15 ? (d.tilt >= 0 ? 1 : -1) * (dmg - 0.15) * 0.17 : 0;
        const dmgDraft = dmg > 0.15 ? -(dmg - 0.15) * 1.9 : 0;
        const dmgTrim = dmg > 0.2 ? d.sinkPitchSign * (dmg - 0.2) * 0.04 : 0;
        d.hull.position.y = dmgDraft + Math.sin(nowS * 0.68 + p) * 0.42 * scale;
        d.hull.rotation.x = dmgTrim + Math.sin(nowS * 0.62 + p * 1.3) * 0.011 * scale;
        d.hull.rotation.z = dmgList + Math.sin(nowS * 0.47 + p * 0.7) * 0.022 * scale;
        // Occasional wind-blown white bow spray mist off the stem only while underway (anchored ships sit quietly on the hook)
        if (!gt.anchored && nowS >= d.nextSpray) {
          d.nextSpray = nowS + 0.55 + Math.random() * 0.65;
          const pos = d.group.position;
          const bowDist = d.model?.at('at_stem')[0] ? -d.model.at('at_stem')[0]!.at.z : L * 0.47;
          const sinH = Math.sin(gt.headingRad);
          const cosH = Math.cos(gt.headingRad);
          const sideOff = (Math.random() < 0.5 ? -1 : 1) * (gt.type.sizeM[1] * 0.24);
          // Bow forward = (+sinH, -cosH), starboard = (+cosH, +sinH)
          const bx = pos.x + sinH * bowDist + cosH * sideOff;
          const bz = pos.z - cosH * bowDist + sinH * sideOff;
          this.fx.smoke(this.tmp.set(bx, pos.y + 1.8 + Math.random() * 1.4, bz), nowS, 1.9, 4.2 + Math.random() * 2.2, 0.92);
        }
      }
      // Progressive warship capsizing & sinking physics animation (settles beneath the North Atlantic over ~50 s with boiler steam & oil smoke!)
      if (d.dead && gt.type.kind === 'ship' && d.hull) {
        const age = Math.max(0, nowS - d.deadAt);
        const sinkT = Math.min(1, age / 52);
        const easeSink = sinkT * sinkT * (3 - 2 * sinkT);
        const maxSinkM = Math.max(12, gt.type.sizeM[2] * 0.72);
        const listSign = d.tilt >= 0 ? 1 : -1;
        d.hull.position.y = -1.4 - easeSink * maxSinkM + Math.sin(nowS * 0.45 + d.swellPhase) * 0.25 * (1 - sinkT);
        d.hull.rotation.z = listSign * (0.12 + easeSink * 0.62); // progressive capsize roll up to ~42°
        d.hull.rotation.x = d.sinkPitchSign * (0.025 + easeSink * 0.21); // bow or stern settles deep into swells
        // Billowing white waterline steam & foaming air-bubble boil while the hull goes under
        if (sinkT < 0.92 && nowS >= d.nextSteam) {
          d.nextSteam = nowS + 0.35 + Math.random() * 0.25;
          const pos = d.group.position;
          const spread = Math.min(34, gt.type.sizeM[0] * 0.24);
          const bx = pos.x + (Math.random() - 0.5) * spread;
          const bz = pos.z + (Math.random() - 0.5) * spread;
          this.fx.smoke(this.tmp.set(bx, pos.y + 1.4 + Math.random() * 2.2, bz), nowS, 4.8 + Math.random() * 2.5, 9 + Math.random() * 6, 0.86 + Math.random() * 0.1);
        }
      }
      // Animate live rotating ground, SAM, and shipboard Top Pair/Top Steer radar dishes (stops immediately when destroyed!)
      if (!d.dead) d.model?.turn(turnS);
      if (!d.dead && d.spinners.length > 0) {
        for (const sp of d.spinners) {
          const spin = sp.userData.spinRadS as number;
          sp.rotation.y = nowS * spin;
        }
      }
      // What burns goes on popping for a while as fuel and ammunition go up: a smaller fireball every few seconds, less often as it dies down.
      if (d.dead && gt.type.burns && nowS - d.deadAt < 46 && nowS >= d.nextPop) {
        const age = nowS - d.deadAt;
        d.nextPop = nowS + 2.5 + Math.random() * 3 + age * 0.15;
        const R = StrikeView.fireballM(gt.type.kind) * (0.35 + 0.18 * Math.random());
        const g = d.group.position;
        const spread = gt.type.kind === 'ship' ? Math.min(26, gt.type.sizeM[0] * 0.18) : 4;
        const yOff = gt.type.kind === 'ship' ? Math.max(1.5, 6.5 * (1 - age / 52)) : 1.5;
        const popPos = this.tmp.set(g.x + (Math.random() - 0.5) * spread, g.y + yOff, g.z + (Math.random() - 0.5) * spread);
        if (this.fx.detonate) {
          this.fx.detonate(popPos, nowS, R, false, gt.type.kind !== 'ship', gt.type.kind === 'ship' ? 'shipCookoff' : 'groundBlast');
        } else {
          this.boom.explosion(popPos, nowS, R);
        }
      }
      // What burned out here goes on smoking, a sunken ship until the water has it.
      if (d.dead && gt.type.burns) {
        const age = nowS - d.deadAt;
        const p = d.group.position;
        const isShip = gt.type.kind === 'ship';
        const large = isShip || gt.type.kind === 'hangar' || gt.type.kind === 'infrastructure';
        const heat = isShip ? Math.min(1, (150 - age) / 40) : 1;
        if (heat > 0) {
          this.fires.push({
            key: gt.uid, x: gt.pos.x, y: gt.pos.y, z: gt.pos.z, drawnY: p.y + (isShip ? 4 : 1), mw: (isShip ? 200 : large ? 100 : 25) * (0.25 + 0.75 * heat),
            heat, footM: large ? 4 : 2.8, ageS: age,
          });
        }
        // Flames take hold in a few seconds. On a ship they ride down with the hull and the water puts them out; on land they die down as in ScarView.
        const flame = Math.min(1, age / 3) * (isShip ? Math.min(1, (46 - age) / 16) : 1 - age / 5760);
        if (this.flames && flame > 0) {
          burning.push(isShip ? this.deckFire(d, gt, flame, 3) : { key: gt.pos.x * 7 + gt.pos.y, x: p.x, y: p.y, z: p.z, size: large ? 1.9 : 1, heat: flame });
        } else if (!this.flames && age < 44 && nowS >= d.nextSmoke) {
          d.nextSmoke = nowS + 0.24;
          const big = gt.type.kind === 'hangar' || isShip ? 2.8 : 1;
          const spread = isShip ? Math.min(24, gt.type.sizeM[0] * 0.16) : 3;
          this.fx.glow(this.tmp.set(p.x + (Math.random() - 0.5) * spread * 0.5, p.y + (isShip ? 4.5 : 1.5), p.z + (Math.random() - 0.5) * spread * 0.5), nowS, 0.55, 4.0 * big, 0.65 + Math.random() * 0.4);
        }
      }
      // Live burning or heavily damaged crippled warship: continuous heavy black oil smoke, deck fires & occasional secondary pops!
      if (!d.dead && gt.type.kind === 'ship' && (gt.burning || gt.damage >= 0.35)) {
        const heavy = gt.burning || gt.damage >= 0.55;
        if (heavy && this.flames) burning.push(this.deckFire(d, gt, 0.55 + 0.45 * Math.min(1, gt.damage), 3));
        if (nowS >= d.nextSmoke) {
          d.nextSmoke = nowS + (heavy ? 0.22 : 0.42);
          const p = d.group.position;
          const deckH = Math.max(8, gt.type.sizeM[2] * 0.36);
          const spread = Math.min(28, gt.type.sizeM[0] * 0.16);
          this.fx.smoke(
            this.tmp.set(p.x + (Math.random() - 0.5) * spread, p.y + deckH, p.z + (Math.random() - 0.5) * spread),
            nowS,
            heavy ? 15 : 10,
            (heavy ? 16 : 10) + Math.random() * 6,
            heavy ? 0.07 + Math.random() * 0.07 : 0.16 + Math.random() * 0.08,
            heavy ? 5 : 3.5,
          );
          if (heavy && !this.flames) {
            this.fx.glow(
              this.tmp.set(p.x + (Math.random() - 0.5) * (spread * 0.6), p.y + deckH * 0.85, p.z + (Math.random() - 0.5) * (spread * 0.6)),
              nowS,
              0.65,
              9.0 + Math.random() * 4.5,
              0.72 + Math.random() * 0.38,
            );
          }
        }
        if (heavy && nowS >= d.nextPop) {
          d.nextPop = nowS + 5 + Math.random() * 7;
          const p = d.group.position;
          const deckH = Math.max(8, gt.type.sizeM[2] * 0.38);
          const popPos = this.tmp.set(p.x + (Math.random() - 0.5) * 14, p.y + deckH, p.z + (Math.random() - 0.5) * 14);
          if (this.fx.detonate) {
            this.fx.detonate(popPos, nowS, 14 + Math.random() * 8, false, false, 'shipCookoff');
          } else {
            this.boom.explosion(popPos, nowS, 14 + Math.random() * 8);
          }
        }
      } else if (!d.dead && gt.type.kind === 'ship' && gt.type.id !== 'ship-kirov' && nowS >= d.nextSmoke) {
        // Iconic Soviet fossil-fuel warship bunker-oil funnel exhaust plumes while steaming (nuclear Kirov stays clean!).
        d.nextSmoke = nowS + 0.65 + Math.random() * 0.35;
        const p = this.onShip(d, 'at_funnel', Math.floor(Math.random() * 4), Math.max(12, gt.type.sizeM[2] * 0.62));
        const shade = gt.type.id === 'ship-kiev' || gt.type.id === 'ship-sverdlov' || gt.type.id === 'ship-roro' ? 0.26 : 0.38;
        this.fx.smoke(p.set(p.x + (Math.random() - 0.5) * 2, p.y, p.z + (Math.random() - 0.5) * 2), nowS, 8.5, 7.5, shade, 2.5);
      }
    }
    this.layColumns(nowS);
    this.flames?.set('now', burning);
    // Distance levels (build U1): full model up close, one merged mesh further out, nothing once it is under a pixel or two.
    // Hidden units stay in the simulation (radar, SAM fire, the ground war); only the drawing stops.
    if (cam) {
      for (const d of this.targets.values()) {
        if (!d.low && !d.model) continue;
        const distM = d.group.position.distanceTo(cam.pos);
        const px = pixelsAcross(d.sizeM, distM, cam.pxScale);
        d.tier = chooseUnitTier(d.tier, px, distM, d.sizeM, GROUND_LOD);
        d.model?.showAt(px);
        const full = d.tier === 'full';
        for (const p of d.fullParts) p.visible = full;
        if (d.low) d.low.visible = d.tier === 'low';
        d.group.visible = d.tier !== 'hidden';
      }
    }
    // Bombs in flight.
    const live = new Set<string>();
    for (const b of st.bombs) {
      live.add(b.id);
      let d = this.bombs.get(b.id);
      if (!d) {
        const ph = b.weapon.physical;
        const retarded = b.weapon.class === 'bomb-retarded';
        const file = cloneWeaponModel(b.weapon.id, undefined, ph.lengthM, !retarded); // a tail brake opens a moment later
        const m: BombMesh = file ? { group: new Group().add(file), setTail: (o) => openParts(file, o > 0.3) } : makeBomb(ph.lengthM, ph.diameterM, retarded);
        this.group.add(m.group);
        d = { group: m.group, bomb: m, retarded, deployS: b.weapon.aero?.retardDeployS ?? 0.4 };
        this.bombs.set(b.id, d);
      }
      this.place(b, d, ahead);
    }
    for (const [id, d] of this.bombs) {
      if (live.has(id)) continue;
      this.group.remove(d.group);
      this.bombs.delete(id);
    }
    // Expanding/fading sea-impact foam rings
    for (let i = this.splashes.length - 1; i >= 0; i--) {
      const s = this.splashes[i]!;
      const age = nowS - s.bornAt;
      if (age >= s.lifeS) {
        this.group.remove(s.mesh);
        s.mesh.geometry.dispose();
        s.mat.dispose();
        this.splashes.splice(i, 1);
      } else {
        const t = Math.max(0, age / s.lifeS);
        const sc = 1 + t * 5.2;
        s.mesh.scale.set(sc, 1, sc);
        s.mat.opacity = 0.72 * (1 - t) * (1 - t);
      }
    }
    if (this.primed < 30) {
      this.primed++;
      for (const m of this.primers) {
        m.frustumCulled = false;
        m.position.set(camX, -50, camZ);
        m.visible = this.primed < 30;
      }
    }
    // Craters, as the next flights will still see them (scarView.ts).
    while (this.craters < st.craters.length) {
      const c = st.craters[this.craters++]!;
      const { x, y } = c.pos;
      const hole: Hole = { x, y, r: c.r, z: 0, rim: Number.NaN, mesh: makeDrapedCrater(c.r, x + y), paved: c.paved === true };
      if (c.paved) {
        const mid = this.runwayTop?.(x, y) ?? null; // beside a runway's edge the runway goes on level
        const h = (px: number, py: number): number => (mid === null ? this.crust(px, py) : this.runwayTop!(px, py) ?? mid);
        const e = c.r * 1.5;
        const up = new Vector3(h(x - e, y) - h(x + e, y), 2 * e, h(x, y + e) - h(x, y - e)).normalize();
        hole.mesh.geometry.dispose();
        hole.mesh = makeCrater(c.r, x + y, up, true);
        hole.z = h(x, y) + PAVED_UP_M;
      } else {
        this.settle(hole);
      }
      this.holes.push(hole);
      this.craterGroup.add(hole.mesh);
    }
    // Close up the ground is drawn finer as it loads.
    if (nowS - this.settledS > 1.5 || nowS < this.settledS) {
      this.settledS = nowS;
      for (const h of this.holes) if (!h.paved && Math.hypot(h.x - camX, -h.y - camZ) < 6000) this.settle(h);
    }
    for (const h of this.holes) this.curvePos(h.mesh.position.set(h.x, h.z, -h.y));
  }

  private holes: Hole[] = [];
  /** A crater of each kind, too small to see, drawn in the first frames: their shaders are made then, not when the first bomb of the flight bursts. */
  private readonly primers = [makeDrapedCrater(1e-4, 0), makeCrater(1e-4, 0, new Vector3(0, 1, 0), true)];
  private primed = 0;

  private settledS = -Infinity;

  /** The ground as it is on screen (m), or the deck of a bridge over it. `drawnLift` knows the decks, but the ground only to half a metre or so. */
  private crust(x: number, y: number): number {
    const sim = this.groundAt?.(x, y) ?? 0;
    const ground = this.drawnGround?.(x, y) ?? sim;
    const deck = sim + (this.drawnLift?.(x, y) ?? 0);
    return deck > ground + 2 ? deck : ground;
  }

  /** Lays a crater on the ground, or leaves it when that has not moved. */
  private settle(h: Hole): void {
    const mid = this.crust(h.x, h.y);
    const e = h.r * 3;
    const rim = this.crust(h.x + e, h.y) + 3 * this.crust(h.x - e, h.y) + 5 * this.crust(h.x, h.y + e) + 7 * this.crust(h.x, h.y - e);
    if (Math.abs(mid + 0.08 - h.z) < 0.02 && Math.abs(rim - h.rim) < 0.1) return;
    h.z = mid + 0.08;
    h.rim = rim;
    drape(h.mesh, (east, north) => this.crust(h.x + east, h.y + north) - mid);
  }

  /** Shells in flight: where each was last seen (three.js axes, and its real height above the sea). */
  private navalShells = new Map<number, { pos: Vector3; altM: number; caliberMm: number }>();
  private seenFlakBursts = new Set<number>();
  private readonly gunTracers = new GunTracers();

  /** Ship and anti-aircraft gunfire: thin tracers, muzzle flashes, water splashes and flak bursts. */
  updateNavalFire(projectiles: ReadonlyArray<NavalProjectile>, bursts: ReadonlyArray<FlakBurstEvent>, nowS: number): void {
    const alive = new Set<number>();
    this.gunTracers.begin();
    for (const p of projectiles) {
      alive.add(p.id);
      const mm = p.caliberMm;
      let entry = this.navalShells.get(p.id);
      const isNew = !entry;
      if (!entry) {
        entry = { pos: new Vector3(), altM: 0, caliberMm: mm };
        this.navalShells.set(p.id, entry);
      }
      this.curvePos(toThree(p.pos, entry.pos));
      entry.altM = p.pos.z;
      if (isNew) {
        // Muzzle flash and gun smoke, sized by calibre: about 2.5 m for 30 mm, 9 m for 130 mm.
        const big = mm >= 76;
        this.fx.glow(entry.pos, nowS, big ? 0.14 : 0.05, 0.5 + mm * 0.065, big ? 1.4 : 0.9);
        if (big) this.fx.smoke(entry.pos, nowS, 3.2, 2 + mm * 0.035, 0.72);
        else if (Math.random() < 0.25) this.fx.smoke(entry.pos, nowS, 1.4, 1 + mm * 0.03, 0.72);
      }
      const sp = Math.hypot(p.vel.x, p.vel.y, p.vel.z);
      if (sp > 1 && hasTracer(mm)) {
        this.gunTracers.add(entry.pos, p.vel.x / sp, p.vel.z / sp, -p.vel.y / sp, sp, p.ageS, p.maxLifeS, mm);
      }
    }
    this.gunTracers.end();
    for (const [id, entry] of this.navalShells) {
      if (alive.has(id)) continue;
      // A shell that fell in the sea throws up a splash: about 2.5 m for 30 mm, 9 m for 130 mm.
      if (entry.altM < 12) {
        const splash = 0.5 + entry.caliberMm * 0.065;
        const y = entry.pos.y - entry.altM;
        this.fx.smoke(this.tmp.set(entry.pos.x, y + splash * 0.3, entry.pos.z), nowS, 1.4, splash, 0.94);
        this.fx.smoke(this.tmp.set(entry.pos.x, y + splash * 0.9, entry.pos.z), nowS + 0.04, 1.1, splash * 0.7, 0.96);
      }
      this.navalShells.delete(id);
    }

    // Spawn expanding dark-charcoal/amber proximity flak bursts in the sky for new DP shell airbursts
    for (const b of bursts) {
      if (this.seenFlakBursts.has(b.id)) continue;
      this.seenFlakBursts.add(b.id);
      this.curvePos(toThree(b.pos, this.tmp));
      const scale = b.caliberMm >= 100 ? 1.35 : b.caliberMm >= 76 ? 1.05 : 0.75;
      this.fx.glow(this.tmp, nowS, 0.35, 14 * scale, 1.35);
      for (let k = 0; k < 4; k++) {
        this.fx.smoke(
          new Vector3(
            this.tmp.x + (Math.random() - 0.5) * 11 * scale,
            this.tmp.y + (Math.random() - 0.5) * 8 * scale,
            this.tmp.z + (Math.random() - 0.5) * 11 * scale,
          ),
          nowS + k * 0.03,
          b.maxAgeS,
          (12 + Math.random() * 8) * scale,
          0.14 + Math.random() * 0.1,
        );
      }
    }
    if (this.seenFlakBursts.size > 400) {
      const keep = new Set(bursts.map((b) => b.id));
      this.seenFlakBursts = keep;
    }
  }

  private place(b: BombInFlight, d: BombDraw, ahead: number): void {
    const v = b.st.vel;
    const pos: Vec3 = { x: b.st.pos.x + v.x * ahead, y: b.st.pos.y + v.y * ahead, z: b.st.pos.z + v.z * ahead };
    this.curvePos(toThree(pos, d.group.position));
    const sp = Math.hypot(v.x, v.y, v.z);
    if (sp > 1) {
      this.dir.set(v.x / sp, v.z / sp, -v.y / sp);
      this.q.setFromUnitVectors(this.fwd, this.dir);
      d.group.quaternion.copy(this.q);
    }
    d.group.visible = b.buriedLeftS === null;
    if (d.retarded) d.bomb.setTail((b.st.age - d.deployS) / 0.25);
  }
}
