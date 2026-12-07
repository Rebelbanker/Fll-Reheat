/*
 * What a crew knows. Nothing is known the instant it is possible: eyes take time to pick a thing up (longer near the edge of what can be
 * seen, much shorter when someone has said where to look), radar and infrared search need a few sweeps, and after noticing there is a
 * reaction time. A contact that goes out of sight is remembered for a while and carried on along its last course.
 * Pure and deterministic. The times are estimates.
 */
import { K_OPTICAL, lineOfSight, type LosTerrain } from '../sensors/lineOfSight';
import { daylightVisualFactor } from '../sensors/observe';
import { transmission, type AtmosphereField } from '../sensors/transmission';
import { DEG, length, qRotateInv, scale, sub, type Quat, type Vec3 } from '../vec';

/** Time to spot an aircraft by eye: a little close in, several seconds near the limit of sight. */
export const SPOT_MIN_S = 0.3;
export const SPOT_EDGE_S = 4;
/** Someone has already said where to look. */
export const CUED_SPOT_FACTOR = 1 / 3;
export const RADAR_ACQUIRE_S = 2;
export const IRST_ACQUIRE_S = 1.5;
/** A sensor that had a contact lets go after this long without it. */
const SENSOR_DROP_S = 1;
/** How long a pilot keeps looking where a contact should be after losing it. */
export const CONTACT_MEMORY_S = 8;

export interface SensorTrack {
  buildS: number;
  lostS: number;
  held: boolean;
}

export interface Contact {
  visual: SensorTrack;
  radar: SensorTrack;
  irst: SensorTrack;
  /** Seconds since any sensor held it; Infinity until one has. */
  unseenS: number;
  lastPos: Vec3;
  lastVel: Vec3;
}

const newTrack = (): SensorTrack => ({ buildS: 0, lostS: 0, held: false });

export function newContact(pos: Vec3, vel: Vec3): Contact {
  return { visual: newTrack(), radar: newTrack(), irst: newTrack(), unseenS: Infinity, lastPos: { ...pos }, lastVel: { ...vel } };
}

function stepTrack(t: SensorTrack, raw: boolean, needS: number, dt: number): boolean {
  if (raw) {
    t.lostS = 0;
    t.buildS = Math.min(needS, t.buildS + dt);
    if (t.buildS >= needS - 1e-9) t.held = true;
  } else {
    t.lostS += dt;
    t.buildS = Math.max(0, t.buildS - dt * 1.5);
    if (t.lostS > SENSOR_DROP_S) t.held = false;
  }
  return t.held && raw;
}

/** How long the eyes need for something `rangeM` away that can be seen out to `maxRangeM`. */
export function spotTimeS(rangeM: number, maxRangeM: number, opts: { cued?: boolean; skill?: number; slow?: number } = {}): number {
  const f = maxRangeM > 0 ? Math.min(1, rangeM / maxRangeM) : 1;
  const base = SPOT_MIN_S + (SPOT_EDGE_S - SPOT_MIN_S) * f * f * f;
  return (base * (opts.cued ? CUED_SPOT_FACTOR : 1) * (opts.slow ?? 1)) / Math.max(0.35, opts.skill ?? 1);
}

export interface ContactLook {
  pos: Vec3;
  vel: Vec3;
  visual: boolean;
  visualNeedS: number;
  radar: boolean;
  irst: boolean;
  cued: boolean;
  skill: number;
}

export interface ContactState {
  visual: boolean;
  radar: boolean;
  irst: boolean;
  /** No sensor has it now, but he had it a moment ago and is still looking. */
  memory: boolean;
}

/** Take one look at one contact. */
export function stepContact(c: Contact, look: ContactLook, dt: number): ContactState {
  const skill = Math.max(0.35, look.skill);
  const visual = stepTrack(c.visual, look.visual, look.visualNeedS, dt);
  const radar = stepTrack(c.radar, look.radar, (RADAR_ACQUIRE_S * (look.cued ? 0.5 : 1)) / skill, dt);
  const irst = stepTrack(c.irst, look.irst, (IRST_ACQUIRE_S * (look.cued ? 0.5 : 1)) / skill, dt);
  if (visual || radar || irst) {
    c.unseenS = 0;
    c.lastPos = { ...look.pos };
    c.lastVel = { ...look.vel };
  } else {
    c.unseenS += dt;
  }
  return { visual, radar, irst, memory: !(visual || radar || irst) && c.unseenS <= CONTACT_MEMORY_S };
}

/** Where a remembered contact should be by now. */
export function rememberedPosition(c: Contact): Vec3 {
  const t = Number.isFinite(c.unseenS) ? c.unseenS : 0;
  return { x: c.lastPos.x + c.lastVel.x * t, y: c.lastPos.y + c.lastVel.y * t, z: c.lastPos.z + c.lastVel.z * t };
}

// ---------------------------------------------------------------------------------------------------------------- missiles coming in

/** A missile's smoke and flame can be seen this far while the motor burns, by day. */
export const MISSILE_PLUME_SEE_M = 6_500;

export interface MissileSightRules {
  /** Half-angle of the cone astern the crew cannot see into, degrees. */
  rearBlindDeg: number;
  /** Below this elevation (degrees, aircraft axes) the airframe is in the way. */
  bellyBlindDeg: number;
  /** How far a missile can still be picked out after burnout, m. */
  coastingSeeM: number;
}

export interface SightScene {
  los: LosTerrain | null;
  air: AtmosphereField | null;
  sunDir: Vec3;
}

/** Could somebody in this aircraft see that missile at all? */
export function missileInSight(
  viewer: { pos: Vec3; q: Quat }, missile: { pos: Vec3; motorOn: boolean }, scene: SightScene, rules: MissileSightRules,
): boolean {
  const to = sub(missile.pos, viewer.pos);
  const range = length(to);
  const day = daylightVisualFactor(scene.sunDir.z, missile.motorOn);
  // A burning motor shows up well even at dusk; a coasting missile at night is next to invisible.
  const max = missile.motorOn ? MISSILE_PLUME_SEE_M * Math.max(0.45, day) : rules.coastingSeeM * day;
  if (range > max) return false;
  if (range > 1) {
    const body = qRotateInv(viewer.q, scale(to, 1 / range));
    const fromTailDeg = Math.acos(Math.max(-1, Math.min(1, -body.x))) / DEG;
    if (fromTailDeg < rules.rearBlindDeg) return false;
    // Body axes: x forward, z down; elevation above the wings' plane.
    const elDeg = Math.asin(Math.max(-1, Math.min(1, -body.z))) / DEG;
    if (elDeg < rules.bellyBlindDeg) return false;
  }
  if (scene.los && !lineOfSight(scene.los, viewer.pos, missile.pos, { k: K_OPTICAL }).clear) return false;
  if (scene.air && transmission(scene.air, viewer.pos, missile.pos, 'visible').t < 0.15) return false;
  return true;
}

/** Seconds of looking before a missile in view is picked up: quick ahead, slow over the shoulder. */
export function missileSpotTimeS(viewer: { pos: Vec3; q: Quat }, missilePos: Vec3): number {
  const to = sub(missilePos, viewer.pos);
  const range = length(to);
  if (range < 1) return 0;
  const body = qRotateInv(viewer.q, scale(to, 1 / range));
  return body.x > 0.5 ? 0.4 : body.x > -0.5 ? 0.9 : 1.8;
}

export interface Notice {
  /** Time spent with it in view. */
  lookedS: number;
  /** Seconds since it was first noticed, or -1 if it has not been. */
  noticedS: number;
}

export const newNotice = (): Notice => ({ lookedS: 0, noticedS: -1 });

/**
 * Move one warning on by `dt`. `electronic` is a receiver that hears it (no looking needed); `inView` says eyes could see it.
 * True once the crew has noticed it and had time to react; it stays true after that.
 */
export function stepNotice(n: Notice, dt: number, inp: { electronic: boolean; inView: boolean; lookNeedS: number; reactionS: number }): boolean {
  if (n.noticedS < 0) {
    if (inp.electronic) n.noticedS = 0;
    else if (inp.inView) {
      n.lookedS += dt;
      if (n.lookedS >= inp.lookNeedS - 1e-9) n.noticedS = 0;
    }
  } else {
    n.noticedS += dt;
  }
  return n.noticedS >= inp.reactionS - 1e-9 && n.noticedS >= 0;
}

// -------------------------------------------------------------------------------------------------------- the player's own side

/**
 * How much help the player's crew and wingman are. Set by difficulty: the easiest sees all round and calls at once; the hardest is held
 * to the same limits as enemy pilots.
 */
export interface CrewAlertness extends MissileSightRules {
  reactionS: number;
  /** Share of the full time to pick up an aircraft by eye (0: at once). */
  spotFactor: number;
  /** Sees any missile within range whether or not there is a way to know of it (the easiest setting). */
  allSeeing: boolean;
}

export type CrewAlertnessId = 'generous' | 'good' | 'fair' | 'strict';

export const CREW_ALERTNESS: Record<CrewAlertnessId, CrewAlertness> = {
  generous: { spotFactor: 0, allSeeing: true, reactionS: 0, rearBlindDeg: 0, bellyBlindDeg: -90, coastingSeeM: 6_500 },
  good: { spotFactor: 0.5, allSeeing: false, reactionS: 0.7, rearBlindDeg: 0, bellyBlindDeg: -60, coastingSeeM: 3_500 },
  fair: { spotFactor: 0.8, allSeeing: false, reactionS: 1.1, rearBlindDeg: 30, bellyBlindDeg: -40, coastingSeeM: 2_000 },
  strict: { spotFactor: 1, allSeeing: false, reactionS: 1.4, rearBlindDeg: 45, bellyBlindDeg: -25, coastingSeeM: 1_200 },
};
