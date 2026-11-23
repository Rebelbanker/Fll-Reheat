import {
  BoxGeometry, CircleGeometry, CylinderGeometry, DoubleSide, Group, Mesh, MeshBasicMaterial, MeshLambertMaterial, type Material, Quaternion, RingGeometry, Vector3,
} from 'three';
import type { BombInFlight, CombatEvent, GroundTarget, GroundTargetType, Strike, Vec3 } from '../sim';
import { toThree } from './frames';
import { makeBomb, type BombMesh } from './bombModel';
import { DamageView } from './damageView';
import { makeDetailedGroundMesh } from './models/groundMeshes';
import { makeDetailedShipMesh } from './models/shipMeshes';

// What the bombing looks like (build W1): the things on the weapons range, bombs in flight, craters, and the fireballs and smoke. Everything here
// only draws what src/sim/combat/strike.ts decides. Ground targets are boxes and a few simple shapes (they are not supposed to be pretty; they
// have to be told apart from a few kilometres, and they have to look dead afterwards).

/** Where the effects go: the combat view's smoke and glow systems. */
export interface EffectSink {
  glow(p: Vector3, nowS: number, lifeS: number, size: number, intensity: number): void;
  smoke(p: Vector3, nowS: number, lifeS: number, size: number, shade: number): void;
}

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
const WHITE = new MeshBasicMaterial({ color: '#f1f1ea', side: DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
const RED = new MeshBasicMaterial({ color: '#c9372c', side: DoubleSide, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });

const box = (w: number, h: number, l: number, m: Material, x = 0, y = 0, z = 0): Mesh => {
  const b = new Mesh(new BoxGeometry(w, h, l), m);
  b.position.set(x, y, z);
  return b;
};

/** A ground target as a group in three.js axes: its length along -z (the nose end), width along x, standing on y = 0. */
export function makeGroundTarget(t: GroundTargetType): Group {
  const ship = makeDetailedShipMesh(t);
  if (ship) return ship;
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

interface TargetDraw { group: Group; dead: boolean; deadAt: number; nextSmoke: number; nextPop: number; tilt: number }
interface BombDraw { group: Group; bomb: BombMesh; retarded: boolean; deployS: number }

export class StrikeView {
  readonly group = new Group();
  private strike: Strike | null = null;
  private readonly targets = new Map<string, TargetDraw>();
  private readonly bombs = new Map<string, BombDraw>();
  private craters = 0;
  private readonly craterGroup = new Group();
  private readonly tmp = new Vector3();
  private readonly dir = new Vector3();
  private readonly q = new Quaternion();
  private readonly fwd = new Vector3(0, 0, -1);

  /** Fireballs, debris and smoke columns for what is destroyed (build D1); the same shapes as an aircraft blowing up. */
  private readonly boom: DamageView;

  constructor(private readonly fx: EffectSink) {
    this.group.add(this.craterGroup);
    this.boom = new DamageView({
      smoke: (p, t, life, size, shade) => fx.smoke(p, t, life, size, shade),
      vapour: (p, t, life, size, shade) => fx.smoke(p, t, life, size, shade),
      glow: (p, t, life, size, k) => fx.glow(p, t, life, size, k),
    });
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
    this.craterGroup.clear();
    this.craters = 0;
    for (const gt of strike.ground) this.addTarget(gt);
  }

  private addTarget(gt: GroundTarget): void {
    const group = makeGroundTarget(gt.type);
    toThree(gt.pos, group.position);
    group.rotation.y = -gt.headingRad;
    this.group.add(group);
    this.targets.set(gt.uid, { group, dead: false, deadAt: 0, nextSmoke: 0, nextPop: 0, tilt: (Math.sin(gt.pos.x * 0.37 + gt.pos.y) * 0.5) * 0.25 });
  }

  private kill(d: TargetDraw, type: GroundTargetType, nowS: number): void {
    d.dead = true;
    d.deadAt = nowS;
    d.group.traverse((o) => { if ((o as Mesh).isMesh && type.kind !== 'runway') (o as Mesh).material = CHAR; });
    if (type.kind === 'hangar') d.group.scale.set(1.05, 0.28, 1.05);
    else if (type.kind === 'bunker') d.group.scale.set(1, 0.7, 1);
    else if (type.kind === 'runway') d.group.scale.set(1, 1, 1);
    else {
      d.group.scale.set(1, 0.6, 1);
      d.group.rotation.z = d.tilt;
    }
  }

  onEvent(e: CombatEvent, nowS: number): void {
    if (e.kind === 'bombBurst') {
      const p = toThree(e.pos, new Vector3());
      // A 1000 lb bomb: a fireball some thirty metres across for about a second, a flash, a column of dust and smoke.
      for (let i = 0; i < 8; i++) this.fx.glow(this.tmp.set(p.x + (Math.random() - 0.5) * 10, p.y + 3 + Math.random() * 8, p.z + (Math.random() - 0.5) * 10), nowS + i * 0.03, 0.9, 26 - i * 2, 0.7 + 0.3 * Math.random());
      const n = e.buried ? 22 : 34;
      for (let i = 0; i < n; i++) {
        this.fx.smoke(this.tmp.set(p.x + (Math.random() - 0.5) * 22, p.y + Math.random() * (e.buried ? 16 : 30), p.z + (Math.random() - 0.5) * 22), nowS + i * 0.02, 7 + Math.random() * 6, 9 + Math.random() * 8, 0.42 + Math.random() * 0.25);
      }
    } else if (e.kind === 'bombDud') {
      const p = toThree(e.pos, new Vector3());
      for (let i = 0; i < 8; i++) this.fx.smoke(this.tmp.set(p.x + (Math.random() - 0.5) * 4, p.y + i * 0.8, p.z + (Math.random() - 0.5) * 4), nowS, 4, 5, 0.5);
    } else if (e.kind === 'groundKill') {
      const p = toThree(e.pos, new Vector3());
      const kind = this.strike?.ground.find((g) => g.uid === e.uid)?.type.kind ?? 'vehicle';
      if (kind !== 'runway' && kind !== 'marker') {
        const R = StrikeView.fireballM(kind);
        this.boom.explosion(p.setY(p.y + R * 0.35), nowS, R);
      } else {
        for (let i = 0; i < 4; i++) this.fx.glow(this.tmp.set(p.x, p.y + 2 + i, p.z), nowS + i * 0.05, 0.6, 12, 0.8);
      }
    }
  }

  /** `ahead` moves bombs along their velocity to the moment being drawn (seconds, usually a little negative). */
  update(nowS: number, ahead: number): void {
    const st = this.strike;
    if (!st) return;
    // Targets: any that fell since the last frame turn black; burning ones smoke.
    for (const gt of st.ground) {
      const d = this.targets.get(gt.uid);
      if (!d) continue;
      if (gt.destroyed && !d.dead) {
        this.kill(d, gt.type, nowS);
        d.nextPop = nowS + 2 + Math.random() * 3;
      }
      // What burns goes on popping for a while as fuel and ammunition go up: a smaller fireball every few seconds, less often as it dies down.
      if (d.dead && gt.type.burns && nowS - d.deadAt < 40 && nowS >= d.nextPop) {
        const age = nowS - d.deadAt;
        d.nextPop = nowS + 2.5 + Math.random() * 3 + age * 0.15;
        const R = StrikeView.fireballM(gt.type.kind) * (0.35 + 0.15 * Math.random());
        const g = d.group.position;
        this.boom.explosion(this.tmp.set(g.x + (Math.random() - 0.5) * 4, g.y + 1.5, g.z + (Math.random() - 0.5) * 4), nowS, R);
      }
      if (d.dead && gt.type.burns && nowS - d.deadAt < 150 && nowS >= d.nextSmoke) {
        d.nextSmoke = nowS + 0.25;
        const p = d.group.position;
        const big = gt.type.kind === 'hangar' || gt.type.kind === 'ship' ? 2.6 : 1;
        this.fx.smoke(this.tmp.set(p.x + (Math.random() - 0.5) * 3, p.y + 2, p.z + (Math.random() - 0.5) * 3), nowS, 9, 6 * big, 0.12 + Math.random() * 0.1);
        if (nowS - d.deadAt < 40) this.fx.glow(this.tmp.set(p.x, p.y + 1.5, p.z), nowS, 0.5, 3.5 * big, 0.5 + Math.random() * 0.4);
      }
      // Iconic Soviet fossil-fuel warship bunker-oil funnel exhaust plumes while steaming (nuclear Kirov stays clean!).
      if (!d.dead && gt.type.kind === 'ship' && gt.type.id !== 'ship-kirov' && nowS >= d.nextSmoke) {
        d.nextSmoke = nowS + 0.65 + Math.random() * 0.35;
        const p = d.group.position;
        const funnelH = Math.max(12, gt.type.sizeM[2] * 0.62);
        const shade = gt.type.id === 'ship-kiev' || gt.type.id === 'ship-sverdlov' || gt.type.id === 'ship-roro' ? 0.26 : 0.38;
        this.fx.smoke(this.tmp.set(p.x + (Math.random() - 0.5) * 2, p.y + funnelH, p.z + (Math.random() - 0.5) * 2), nowS, 8.5, 7.5, shade);
      }
    }
    // Bombs in flight.
    const live = new Set<string>();
    for (const b of st.bombs) {
      live.add(b.id);
      let d = this.bombs.get(b.id);
      if (!d) {
        const ph = b.weapon.physical;
        const m = makeBomb(ph.lengthM, ph.diameterM, b.weapon.class === 'bomb-retarded');
        this.group.add(m.group);
        d = { group: m.group, bomb: m, retarded: b.weapon.class === 'bomb-retarded', deployS: b.weapon.aero?.retardDeployS ?? 0.4 };
        this.bombs.set(b.id, d);
      }
      this.place(b, d, ahead);
    }
    for (const [id, d] of this.bombs) {
      if (live.has(id)) continue;
      this.group.remove(d.group);
      this.bombs.delete(id);
    }
    // Craters: a dark disc where each bomb went off.
    while (this.craters < st.craters.length) {
      const c = st.craters[this.craters++]!;
      const disc = new Mesh(new CircleGeometry(c.r, 20), new MeshBasicMaterial({ color: '#2a251d', transparent: true, opacity: 0.85, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }));
      disc.rotation.x = -Math.PI / 2;
      toThree(c.pos, disc.position);
      disc.position.y += 0.12;
      this.craterGroup.add(disc);
    }
  }

  private place(b: BombInFlight, d: BombDraw, ahead: number): void {
    const v = b.st.vel;
    const pos: Vec3 = { x: b.st.pos.x + v.x * ahead, y: b.st.pos.y + v.y * ahead, z: b.st.pos.z + v.z * ahead };
    toThree(pos, d.group.position);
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
