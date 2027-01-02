import {
  BoxGeometry, type BufferGeometry, Color, Group, InstancedMesh, Matrix4, Mesh, MeshLambertMaterial, Quaternion, Vector3, type Material,
} from 'three';
import { MeshLambertNodeMaterial } from 'three/webgpu';
import { isCrater, type BattleScar } from '../campaign/engine';
import type { GroundTargetType } from '../sim';
import { BURN_GEO, CRATER_GEO, PAVED_GEO, PAVED_ORDER, PAVED_UP_M, RUBBLE, SCORCH, UP, jag } from './craterMesh';
import { aboveSea } from './models/shipMeshes';
import { SmokeColumns } from './smokeColumns';
import type { SmokeWind } from './smokeWind';
import type { WreckFires } from './wreckFires';
import { makeGroundTarget, type EffectSink } from './strikeView';
import { atmoUniforms, planetCurvatureDropM } from './tsl/atmosphereNodes';
import { bakeLowGeometry } from './unitLod';

// Craters, wrecks and crash sites from earlier flights (ADR-078). All of one kind is one draw call, and the lists are only made again when the
// camera has moved on, so a battlefield costs next to nothing from frame to frame. What burned lately still smokes.

const NEAR_CRATER_M = 9_000;
const NEAR_WRECK_M = 8_000;
const NEAR_BIG_M = 28_000;
const MOVE_M = 120;
/** The ground close to the camera is drawn finer as it loads, so heights are looked up again this often. */
const REFRESH_S = 1.5;
const SMOKE_FROM_M = 32_000;
/** The most fires that smoke at once: the nearest. */
const MAX_FIRES = 16;
/** How long things burn and smoulder (hours). */
const SMOKES_H = { ship: 36, big: 12, vehicle: 5, crash: 3 };

const WRECK = new MeshLambertMaterial({ vertexColors: true });
const SHIPWRECK = new MeshLambertNodeMaterial({ vertexColors: true });
SHIPWRECK.maskNode = aboveSea;
const SCRAP = new MeshLambertMaterial({ color: '#8d8880' });
/** What is left of an aircraft: a torn fuselage, a wing, a tail and scraps, all burnt. */
function crashGeometry(): BufferGeometry | null {
  const g = new Group();
  const bit = (w: number, h: number, l: number, x: number, y: number, z: number, rx: number, ry: number, rz: number): void => {
    const m = new Mesh(new BoxGeometry(w, h, l), SCRAP);
    m.position.set(x, y, z);
    m.rotation.set(rx, ry, rz);
    g.add(m);
  };
  bit(1.5, 1.3, 6.5, 0, 0.5, 1, 0.08, 0.2, 0.3);
  bit(5.5, 0.22, 2.6, 4.2, 0.35, 2.5, 0.1, 0.5, 0.12);
  bit(3.4, 0.2, 2.2, -4, 0.3, -3, 0.05, -0.7, -0.2);
  bit(0.2, 2.6, 2.2, 1.2, 1.1, 5.5, 0.2, 0.3, 0.5);
  for (let i = 0; i < 12; i++) bit(0.4 + jag(i, 1), 0.2 + 0.3 * jag(i, 2), 0.5 + jag(i, 3), (jag(i, 4) - 0.5) * 26, 0.12, (jag(i, 5) - 0.5) * 26, 0, jag(i, 6) * 6, 0.2);
  return bakeLowGeometry(g);
}

const AXIS_X = new Vector3(1, 0, 0);
const AXIS_Z = new Vector3(0, 0, 1);

/** Burnt paint: the colours go, light and dark parts can still be told apart. */
function char(geo: BufferGeometry): void {
  const c = geo.attributes.color!;
  for (let i = 0; i < c.count; i++) {
    const v = 0.03 + 0.09 * (0.3 * c.getX(i) + 0.6 * c.getY(i) + 0.1 * c.getZ(i));
    c.setXYZ(i, v, v, v);
  }
}

/** Buckles and tears what stands up: corners that share a place move together, so no gaps open. */
function crumple(geo: BufferGeometry, sizeM: number, much: number): void {
  const p = geo.attributes.position!;
  geo.computeBoundingBox();
  const top = Math.max(0.5, geo.boundingBox!.max.y);
  const give = Math.min(1.6, sizeM * 0.06) * much;
  for (let i = 0; i < p.count; i++) {
    const k = Math.round(p.getX(i) * 5) * 7 + Math.round(p.getY(i) * 5) * 131 + Math.round(p.getZ(i) * 5) * 57;
    const up = Math.min(1, Math.max(0, p.getY(i) / top));
    p.setXYZ(i, p.getX(i) + (jag(k, 1) - 0.5) * give * up, p.getY(i) * (1 - 0.55 * much * jag(k, 2) * up), p.getZ(i) + (jag(k, 3) - 0.5) * give * up);
  }
  geo.computeVertexNormals();
}

/** What was only left behind keeps its paint, so it is a kind of its own. */
const kindOf = (s: BattleScar): string => (s.cold ? `${s.t} left` : s.t);

type Size = keyof typeof SMOKES_H;
/** How hot they burn at first (megawatts): the hotter, the higher the smoke climbs before the wind has carried it off. */
const HEAT_MW: Record<Size, number> = { ship: 200, big: 100, vehicle: 25, crash: 25 };
interface Kind { mesh: InstancedMesh; size: Size; squash: number; footM: number; lengthM: number }
interface Placed { s: BattleScar; kind: Kind | null; ageH: number; burns: boolean }

export class ScarView {
  readonly group = new Group();
  /** Flames as pictures (wreckFires.ts); null: glowing puffs as before. */
  flames: WreckFires | null = null;
  private items: Placed[] = [];
  private kinds = new Map<string, Kind>();
  private craters: InstancedMesh | null = null;
  /** Holes in runways. */
  private holes: InstancedMesh | null = null;
  private burns: InstancedMesh | null = null;
  private fires: Array<{ p: Placed; nextAt: number; dist: number }> = [];
  private readonly smoke: SmokeColumns;
  private atX = Infinity;
  private atY = Infinity;
  private atS = -Infinity;
  private readonly m = new Matrix4();
  private readonly pos = new Vector3();
  private readonly up = new Vector3();
  private readonly q = new Quaternion();
  private readonly q2 = new Quaternion();
  private readonly scale = new Vector3();
  private readonly tint = new Color();

  /** `groundAt` is the ground as it is drawn. */
  constructor(
    private readonly fx: EffectSink,
    private readonly groundAt: (x: number, y: number) => number,
    wind: SmokeWind,
    /** The height a runway is drawn at, or null off the runways. */
    private readonly runwayTop: (x: number, y: number) => number | null = () => null,
  ) {
    this.smoke = new SmokeColumns(MAX_FIRES, wind, groundAt);
  }

  /** The scars this flight finds, at campaign hour `hour`. */
  set(scars: ReadonlyArray<BattleScar>, hour: number, types: ReadonlyArray<GroundTargetType>): void {
    this.group.clear();
    this.smoke.set([], 0);
    this.group.add(this.smoke.mesh);
    for (const k of this.kinds.values()) {
      k.mesh.dispose();
      k.mesh.geometry.dispose();
    }
    this.craters?.dispose();
    this.holes?.dispose();
    this.burns?.dispose();
    this.craters = this.holes = this.burns = null;
    this.kinds.clear();
    const wrecks = scars.filter((s) => !isCrater(s));
    for (const key of new Set(wrecks.map(kindOf))) {
      const same = wrecks.filter((s) => kindOf(s) === key);
      const kind = this.makeKind(same[0]!, types.find((x) => x.id === same[0]!.t), same.length);
      if (kind) this.kinds.set(key, kind);
    }
    this.items = scars.map((s) => ({
      s, kind: this.kinds.get(kindOf(s)) ?? null, ageH: Math.max(0, hour - s.h),
      burns: !s.cold && (s.t === 'crash' || Boolean(types.find((x) => x.id === s.t)?.burns)),
    }));
    const paved = scars.filter((s) => s.p).length;
    if (scars.length > wrecks.length + paved) this.craters = this.flat(CRATER_GEO, scars.length - wrecks.length - paved);
    if (paved > 0) {
      this.holes = this.instances(PAVED_GEO, RUBBLE, paved);
      this.holes.renderOrder = PAVED_ORDER;
    }
    if (wrecks.length > 0) this.burns = this.flat(BURN_GEO, wrecks.length);
    this.fires = [];
    this.atS = -Infinity;
  }

  private flat(geo: BufferGeometry, n: number): InstancedMesh {
    const mesh = this.instances(geo, SCORCH, n);
    mesh.renderOrder = 1;
    return mesh;
  }

  private instances(geo: BufferGeometry, mat: Material, n: number): InstancedMesh {
    const mesh = new InstancedMesh(geo, mat, n);
    mesh.setColorAt(0, this.tint.set(1, 1, 1));
    mesh.count = 0;
    mesh.visible = false;
    mesh.frustumCulled = false;
    this.group.add(mesh);
    return mesh;
  }

  private makeKind(s: BattleScar, type: GroundTargetType | undefined, n: number): Kind | null {
    if (s.t !== 'crash' && !type) return null;
    const root = type ? makeGroundTarget(type) : null;
    const geo = root ? bakeLowGeometry(root.getObjectByName('ship-hull') ?? root, (o) => /ship-wake|night-lights|driving-lights/.test(o.name) || Boolean(o.userData?.isWake)) : crashGeometry();
    if (!geo) return null;
    if (!s.cold) {
      char(geo);
      if (type && type.kind !== 'ship') crumple(geo, type.sizeM[0], /hangar|infrastructure|bunker/.test(type.kind) ? 1 : 0.4);
    }
    const mesh = this.instances(geo, type?.kind === 'ship' ? SHIPWRECK : WRECK, n);
    mesh.castShadow = true;
    const k = type?.kind;
    const big = k === 'hangar' || k === 'infrastructure' || k === 'bunker';
    return {
      mesh, size: k === 'ship' ? 'ship' : big ? 'big' : type ? 'vehicle' : 'crash',
      squash: k === 'hangar' ? 0.28 : k === 'bunker' ? 0.7 : k === 'infrastructure' ? 0.45 : k === 'ship' || !type || s.cold ? 1 : 0.6,
      footM: type ? type.sizeM[0] * 0.62 : 11,
      lengthM: type ? type.sizeM[0] : 14,
    };
  }

  /** `x`, `y` is the camera on the map. */
  update(x: number, y: number, nowS: number): void {
    if (this.items.length === 0) return;
    if (Math.hypot(x - this.atX, y - this.atY) > MOVE_M || nowS - this.atS > REFRESH_S || nowS < this.atS) this.place(x, y, nowS);
    this.smoke.update(nowS);
    for (const f of this.fires) if (nowS >= f.nextAt) this.glow(f, nowS);
  }

  private place(x: number, y: number, nowS: number): void {
    this.atX = x;
    this.atY = y;
    this.atS = nowS;
    let craters = 0;
    let holes = 0;
    let burns = 0;
    const count = new Map<Kind, number>();
    const fires: Array<{ p: Placed; nextAt: number; dist: number }> = [];
    const lit = new Map(this.fires.map((f) => [f.p, f.nextAt]));
    for (const p of this.items) {
      const { s, kind } = p;
      const dist = Math.hypot(s.x - x, s.y - y);
      const near = !kind ? NEAR_CRATER_M : kind.size === 'ship' || kind.size === 'big' ? NEAR_BIG_M : NEAR_WRECK_M;
      if (kind && p.burns && dist < SMOKE_FROM_M && p.ageH < SMOKES_H[kind.size]) fires.push({ p, dist, nextAt: lit.get(p) ?? nowS });
      if (dist > near || (!kind && !isCrater(s))) continue;
      const g = this.stand(s.x, s.y, x, y, s.p);
      const spin = -(s.a * Math.PI) / 180;
      if (!kind) {
        // Weather wears the black off: after two days it is bare earth.
        const age = Math.min(1, p.ageH / 48);
        this.q.setFromUnitVectors(UP, this.slope(s.x, s.y, s.a * 1.5, s.p)).multiply(this.q2.setFromAxisAngle(UP, s.x + s.y));
        if (s.p) {
          this.holes!.setMatrixAt(holes, this.m.compose(this.pos.set(s.x, g + PAVED_UP_M, -s.y), this.q, this.scale.setScalar(s.a)));
          this.holes!.setColorAt(holes++, this.tint.setScalar(1));
          continue;
        }
        this.craters!.setMatrixAt(craters, this.m.compose(this.pos.set(s.x, g + 0.08, -s.y), this.q, this.scale.setScalar(s.a)));
        this.craters!.setColorAt(craters++, this.tint.setScalar(1 + age * 0.9));
        continue;
      }
      const ship = kind.size === 'ship';
      const tilt = s.cold ? 0 : (((s.x * 13 + s.y * 7) % 100) / 100 - 0.5) * (ship ? 0.5 : 0.24);
      if (ship) this.q.identity();
      else this.q.setFromUnitVectors(UP, this.slope(s.x, s.y, 5));
      this.q.multiply(this.q2.setFromAxisAngle(UP, spin));
      if (ship || kind.size === 'vehicle') {
        this.q.multiply(this.q2.setFromAxisAngle(AXIS_Z, tilt + (ship ? Math.sign(tilt || 1) * 0.2 : 0)));
        if (ship) this.q.multiply(this.q2.setFromAxisAngle(AXIS_X, tilt < 0 ? -0.05 : 0.05));
      }
      // Aground: the hull is under, the upperworks stand out of the water.
      const sunk = ship ? Math.max(1.5, kind.lengthM * 0.045) : 0;
      const rust = Math.min(1, p.ageH / 60);
      const i = count.get(kind) ?? 0;
      count.set(kind, i + 1);
      kind.mesh.setMatrixAt(i, this.m.compose(this.pos.set(s.x, g - sunk, -s.y), this.q, this.scale.set(1, kind.squash, 1)));
      kind.mesh.setColorAt(i, s.cold ? this.tint.setScalar(1) : this.tint.setRGB(1 + 0.8 * rust, 0.95 + 0.3 * rust, 0.9 + 0.08 * rust));
      if (!ship && !s.cold) {
        this.q.setFromUnitVectors(UP, this.slope(s.x, s.y, kind.footM)).multiply(this.q2.setFromAxisAngle(UP, spin));
        this.burns!.setMatrixAt(burns, this.m.compose(this.pos.set(s.x, g + 0.05, -s.y), this.q, this.scale.setScalar(kind.footM)));
        this.burns!.setColorAt(burns++, this.tint.setScalar(1 + Math.min(1, p.ageH / 48)));
      }
    }
    if (this.craters) show(this.craters, craters);
    if (this.holes) show(this.holes, holes);
    if (this.burns) show(this.burns, burns);
    for (const k of this.kinds.values()) show(k.mesh, count.get(k) ?? 0);
    this.fires = fires.sort((a, b) => a.dist - b.dist).slice(0, MAX_FIRES);
    this.smoke.set(this.fires.map(({ p: { s, kind, ageH } }) => {
      const k = 1 - ageH / SMOKES_H[kind!.size];
      const big = kind!.size === 'ship' ? 2.4 : kind!.size === 'big' ? 2 : 1;
      return {
        key: s.x * 7 + s.y, x: s.x, y: s.y, z: Math.max(0, this.groundAt(s.x, s.y)), drawnY: this.stand(s.x, s.y, x, y) + 0.5,
        mw: HEAT_MW[kind!.size] * (0.25 + 0.75 * k), heat: k, footM: (1.6 + 1.2 * k) * Math.sqrt(big),
      };
    }).reverse(), nowS);
    this.flames?.set('earlier', this.fires.filter(({ p }) => p.ageH <= 1.5).map(({ p: { s, kind, ageH } }) => ({
      key: s.x * 7 + s.y, x: s.x, y: this.stand(s.x, s.y, x, y), z: -s.y, size: kind!.size === 'ship' ? 2.4 : kind!.size === 'big' ? 1.9 : 1, heat: 1 - ageH / 1.6,
    })));
  }

  /** Height of the ground as drawn, lowered with the curve of the Earth as seen from the camera. */
  private stand(x: number, y: number, camX: number, camY: number, paved = false): number {
    const h = Math.max(0, this.height(x, y, paved));
    return atmoUniforms.curvature.value > 0.5 ? h - planetCurvatureDropM(x - camX, y - camY, true) : h;
  }

  private height(x: number, y: number, paved: boolean): number {
    return (paved ? this.runwayTop(x, y) : null) ?? this.groundAt(x, y);
  }

  private slope(x: number, y: number, reachM: number, paved = false): Vector3 {
    const mid = paved ? this.runwayTop(x, y) : null; // beside a runway's edge the runway goes on level, not down to the grass
    const h = (px: number, py: number): number => (mid === null ? this.groundAt(px, py) : this.runwayTop(px, py) ?? mid);
    const e = h(x + reachM, y) - h(x - reachM, y);
    const n = h(x, y + reachM) - h(x, y - reachM);
    return this.up.set(-e, 2 * reachM, n).normalize();
  }

  /** Flames at the foot of what burned within the last hour or two. */
  private glow(f: { p: Placed; nextAt: number }, nowS: number): void {
    const { s, kind, ageH } = f.p;
    f.nextAt = nowS + 0.5 + 0.4 * Math.random();
    if (ageH > 1.5 || this.flames) return;
    const big = kind!.size === 'ship' ? 2.4 : kind!.size === 'big' ? 2 : 1;
    this.fx.glow(this.pos.set(s.x + (Math.random() - 0.5) * 3, this.stand(s.x, s.y, this.atX, this.atY) + 1.6, -s.y + (Math.random() - 0.5) * 3), nowS, 0.9, 3 * big, 0.6);
  }
}

function show(mesh: InstancedMesh, n: number): void {
  mesh.count = n;
  mesh.visible = n > 0;
  if (n === 0) return;
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
}
