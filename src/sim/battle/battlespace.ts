import type { EngineHeat, Signatures, StoresRcsProfile } from '../signatures';
import { attitudeFromEuler } from '../attitude';
import { DEG, Quat, Vec3, dot, length, normalize, qIdentity, qRotate, sub } from '../vec';
import { stepDecoy, type Decoy } from '../countermeasures';
import type { LosTerrain } from '../sensors/lineOfSight';
import {
  chaffCorridorAttenuation, observeChaff, observeFlare, observeHeat, observeRadar, observeSun, radarSeparates, sunInCone, type ObservationDetail, type SensedObject, type SensorEnvironment,
} from '../sensors/observe';
import { angleBetween } from '../sensors/seeker';
import { newSeeker, stepSeeker, type SeekerObservation, type SeekerSpec, type SeekerState } from '../sensors/seeker';
import type { AtmosphereField } from '../sensors/transmission';
import { Rng } from './rng';

// The battlespace: everything that moves or can be seen (the player's jet, targets, later missiles, bombs, SAM sites and AI aircraft) and the
// sensors watching them. Stepped at the sim's fixed rate, pure and deterministic, so it can run in tests and later on a multiplayer server.
// Plan: claude/WEAPONS-PLAN.md section 2.

export type Team = 'blue' | 'red' | 'neutral';
export type EntityKind = 'aircraft' | 'target' | 'site' | 'missile';

/** A path a scripted target flies, as an exact function of time (so tests and replays agree to the millimetre). */
export type ScriptedPath =
  | { kind: 'circle'; cx: number; cy: number; z: number; radiusM: number; speedMs: number; clockwise: boolean; phaseRad: number }
  | { kind: 'line'; x: number; y: number; z: number; vx: number; vy: number; vz: number };

export interface BattleEntity extends SensedObject {
  name: string;
  team: Team;
  kind: EntityKind;
  path?: ScriptedPath;
  /** Seconds the path has run. */
  pathT: number;
}

/** Position, velocity and attitude on a scripted path at time t. Circles bank for a level turn. */
export function pathState(p: ScriptedPath, t: number): { pos: Vec3; vel: Vec3; q: Quat } {
  if (p.kind === 'line') {
    const vel = { x: p.vx, y: p.vy, z: p.vz };
    const pos = { x: p.x + p.vx * t, y: p.y + p.vy * t, z: p.z + p.vz * t };
    const sp = length(vel);
    const heading = Math.atan2(p.vx, p.vy);
    const pitch = sp > 0 ? Math.asin(p.vz / sp) : 0;
    return { pos, vel, q: attitudeFromEuler(heading, pitch, 0) };
  }
  const sign = p.clockwise ? -1 : 1;
  const w = (sign * p.speedMs) / p.radiusM;
  const a = p.phaseRad + w * t; // maths angle, east = 0
  const pos = { x: p.cx + p.radiusM * Math.cos(a), y: p.cy + p.radiusM * Math.sin(a), z: p.z };
  const vel = { x: -p.radiusM * w * Math.sin(a), y: p.radiusM * w * Math.cos(a), z: 0 };
  const heading = Math.atan2(vel.x, vel.y);
  const bank = Math.atan((p.speedMs * p.speedMs) / (p.radiusM * 9.80665)) * (p.clockwise ? 1 : -1);
  return { pos, vel, q: attitudeFromEuler(heading, 0, bank) };
}

/** A sensor following one target: a seeker on a jet's rail or in a missile, or a radar on a site or a jet. */
export interface SensorUnit {
  id: string;
  kind: 'heat' | 'radar';
  spec: SeekerSpec;
  /** The entity carrying it (its nose is the boresight), or null for a fixed site at `fixedPos`. */
  hostId: string | null;
  fixedPos?: Vec3;
  /** Which way a fixed sensor faces (ignored by a full-circle search radar). */
  fixedBoresight?: Vec3;
  targetId: string;
  state: SeekerState;
  /** This shot is not taken in by flares or chaff. */
  ignoresDecoys?: boolean;
  /** Update every this many sim steps (5 = 20 times a second at 100 Hz). */
  everyTicks: number;
  caged: boolean;
  recage: boolean;
  /** The latest look, for the debug overlay and tests. */
  last: ObservationDetail | null;
  /** Whether the sun was in its view at the last look. */
  sunInView: boolean;
  /** Incremented each time this sensor performs a seeker look/update. */
  lookCount?: number;
}

export interface BattleEnvironment {
  los: LosTerrain | null;
  air: AtmosphereField | null;
  sunDir: Vec3;
  sunTransmissionAt?: (p: Vec3) => number;
  /** The wind at a point and time (flares and chaff drift with it). None: still air. */
  windAt?: (p: Vec3, t: number) => Vec3;
}

/** Decoys are only looked at when they are within this many times a sensor's beam of where it looks (or 3 degrees), to save work. */
const DECOY_LOOK_BEAMS = 3;

export class Battlespace {
  tick = 0;
  time = 0;
  readonly entities: BattleEntity[] = [];
  readonly sensors: SensorUnit[] = [];
  /** Flares and chaff in the air, stepped here. */
  readonly decoys: Decoy[] = [];
  /**
   * Decoys belonging to another battlespace that this one's sensors should also see (the sensor check watches the flares and chaff the
   * player's jet throws out in the main engagement). Not stepped here.
   */
  decoySource: (() => Decoy[]) | null = null;
  readonly rng: Rng;
  env: BattleEnvironment;

  constructor(env: BattleEnvironment, seed = 1) {
    this.env = env;
    this.rng = new Rng(seed);
  }

  entity(id: string): BattleEntity | undefined {
    return this.entities.find((e) => e.id === id);
  }

  /** Add an entity; one on a path is placed on it straight away. */
  add(e: Omit<BattleEntity, 'pathT'> & { pathT?: number }): BattleEntity {
    const ent: BattleEntity = { ...e, pathT: e.pathT ?? 0 };
    if (ent.path) Object.assign(ent, pathState(ent.path, ent.pathT));
    this.entities.push(ent);
    return ent;
  }

  remove(id: string): void {
    const i = this.entities.findIndex((e) => e.id === id);
    if (i >= 0) this.entities.splice(i, 1);
    for (let j = this.sensors.length - 1; j >= 0; j--) if (this.sensors[j]!.hostId === id) this.sensors.splice(j, 1);
  }

  addSensor(u: Omit<SensorUnit, 'state' | 'last' | 'sunInView'>): SensorUnit {
    const unit: SensorUnit = { ...u, state: newSeeker(this.boresightOf(u as SensorUnit), u.targetId), last: null, sunInView: false, lookCount: 0 };
    this.sensors.push(unit);
    return unit;
  }

  removeSensor(id: string): void {
    const i = this.sensors.findIndex((s) => s.id === id);
    if (i >= 0) this.sensors.splice(i, 1);
  }

  /** Copy a simulated aircraft's state in (the player's jet is flown by its own Simulation; the battlespace only watches it). */
  sync(id: string, s: { pos: Vec3; vel: Vec3; q: Quat; mach: number; engine: EngineHeat; gearDown: number; bayOpen?: number; storesRcsM2?: number; storesRcs?: StoresRcsProfile; ecmDb?: number }): void {
    const e = this.entity(id);
    if (!e) return;
    e.pos = { ...s.pos };
    e.vel = { ...s.vel };
    e.q = { ...s.q };
    e.mach = s.mach;
    e.engine = { ...s.engine };
    e.gearDown = s.gearDown;
    e.bayOpen = s.bayOpen ?? 0;
    e.storesRcsM2 = s.storesRcsM2 ?? e.storesRcsM2;
    if (s.storesRcs !== undefined) e.storesRcs = s.storesRcs;
    if (s.ecmDb !== undefined) e.ecmDb = s.ecmDb;
  }

  private boresightOf(u: SensorUnit): Vec3 {
    if (u.hostId) {
      const h = this.entity(u.hostId);
      if (h) return normalize(qRotate(h.q, { x: 1, y: 0, z: 0 }));
    }
    return normalize(u.fixedBoresight ?? { x: 0, y: 1, z: 0 });
  }

  private sensorPos(u: SensorUnit): { pos: Vec3; vel: Vec3 } {
    if (u.hostId) {
      const h = this.entity(u.hostId);
      if (h) return { pos: h.pos, vel: h.vel };
    }
    return { pos: u.fixedPos ?? { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 } };
  }

  addDecoy(d: Decoy): Decoy {
    this.decoys.push(d);
    return d;
  }

  /** Every decoy its sensors can see: its own and any from `decoySource`. */
  allDecoys(): Decoy[] {
    const ext = this.decoySource?.() ?? [];
    return ext.length === 0 ? this.decoys : this.decoys.concat(ext);
  }

  decoy(id: string): Decoy | undefined {
    return this.allDecoys().find((d) => d.id === id);
  }

  /**
   * What a sensor sees right now: its target, the sun for a heat-seeker, and the decoys near where it looks (flares for a heat-seeker,
   * chaff for a radar). A radar's range and Doppler gates sit on what it follows: its target, or the chaff it has been pulled onto, so once
   * a radar is on the chaff it is the aircraft it can no longer see.
   */
  look(u: SensorUnit): SeekerObservation[] {
    const target = this.entity(u.targetId);
    const { pos, vel } = this.sensorPos(u);
    const env: SensorEnvironment = this.env;
    const out: SeekerObservation[] = [];
    const groundRadar = u.hostId === null;
    if (target) {
      u.last = u.kind === 'heat' ? observeHeat(u.spec, pos, target, env, u.state.pointing) : observeRadar(u.spec, pos, vel, target, env, groundRadar);
      out.push(u.last.obs);
    } else {
      u.last = null;
    }
    if (u.kind === 'heat' && u.spec.ir && u.spec.ir.sunSnr > 0) {
      u.sunInView = sunInCone(u.spec, u.state.pointing, this.env.sunDir);
      if (u.sunInView) out.push(observeSun(u.spec, pos, env));
    }
    const decoys = this.allDecoys();
    if (u.kind === 'radar' && target && u.last && !u.last.obs.blocked && decoys.length > 0) {
      const corridor = chaffCorridorAttenuation(pos, target.pos, decoys, u.spec.radar?.jamFactor ?? 0.85);
      if (corridor.snrScale < 1) {
        u.last.obs.snr *= corridor.snrScale;
        u.last.obs.jamJitterDeg = Math.hypot(u.last.obs.jamJitterDeg ?? 0, corridor.jitterDeg);
      }
    }
    if (decoys.length === 0 || u.ignoresDecoys) return out;
    const cull = Math.max(DECOY_LOOK_BEAMS * ((u.spec.beamDeg ?? u.spec.fovDeg) / 2) * DEG, 3 * DEG);
    const near = decoys.filter((d) => !d.done && d.kind === (u.kind === 'heat' ? 'flare' : 'chaff') && angleBetween(u.state.pointing, sub(d.pos, pos)) <= cull);
    if (near.length === 0) return out;
    if (u.kind === 'heat') {
      for (const d of near) out.push(observeFlare(u.spec, pos, d, env));
      return out;
    }
    const chaff = near.map((d) => observeChaff(u.spec, pos, vel, d, env, groundRadar));
    const tObs = u.last?.obs;
    const tGate = target && tObs ? { rangeM: tObs.rangeM, closingMs: dot(sub(target.vel, vel), tObs.dir) } : null;
    const onChaff = u.state.mode === 'decoyed' ? chaff.find((c) => c.obs.id === u.state.trackedId) : undefined;
    const ref = onChaff ? { rangeM: onChaff.obs.rangeM, closingMs: onChaff.closingMs } : tGate;
    if (ref && onChaff && tObs && tGate && !tObs.blocked) {
      const why = radarSeparates(u.spec, ref, tGate);
      if (why) {
        tObs.blocked = why;
        tObs.snr = 0;
      }
    }
    for (const c of chaff) {
      if (ref && c !== onChaff && !c.obs.blocked) {
        const why = radarSeparates(u.spec, ref, { rangeM: c.obs.rangeM, closingMs: c.closingMs });
        if (why) {
          c.obs.blocked = why;
          c.obs.snr = 0;
        }
      }
      out.push(c.obs);
    }
    return out;
  }

  /** Advance everything by one fixed step of `dt` seconds. */
  step(dt: number): void {
    this.tick++;
    this.time += dt;
    for (const e of this.entities) {
      if (!e.path) continue;
      e.pathT += dt;
      const st = pathState(e.path, e.pathT);
      e.pos = st.pos;
      e.vel = st.vel;
      e.q = st.q;
    }
    const still = { x: 0, y: 0, z: 0 };
    for (const d of this.decoys) stepDecoy(d, dt, this.env.windAt ? this.env.windAt(d.pos, this.time) : still);
    for (let i = this.decoys.length - 1; i >= 0; i--) if (this.decoys[i]!.done) this.decoys.splice(i, 1);
    for (const u of this.sensors) {
      if (this.tick % Math.max(1, u.everyTicks) !== 0) continue;
      const obs = this.look(u);
      stepSeeker(u.spec, u.state, obs, this.boresightOf(u), dt * Math.max(1, u.everyTicks), { caged: u.caged, recage: u.recage });
      u.lookCount = (u.lookCount ?? 0) + 1;
    }
  }

  /** Distance between two entities, metres. */
  range(a: string, b: string): number {
    const ea = this.entity(a);
    const eb = this.entity(b);
    return ea && eb ? length(sub(ea.pos, eb.pos)) : Infinity;
  }
}

/** A blank sensed object (for tests and for adding entities). */
export function blankObject(id: string, signatures: Signatures | null, pos: Vec3 = { x: 0, y: 0, z: 0 }): SensedObject {
  return {
    id, pos, vel: { x: 0, y: 0, z: 0 }, q: qIdentity(), signatures, engine: { power: 0.9, reheat: 0 }, mach: 0, gearDown: 0, bayOpen: 0,
    storesRcsM2: 0, seed: id.split('').reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) | 0, 7),
  };
}

