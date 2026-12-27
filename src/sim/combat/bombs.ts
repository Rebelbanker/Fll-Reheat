import { atmosphere } from '../atmosphere';
import { lookup } from '../tables';
import { G0, type Vec3 } from '../vec';
import type { WeaponSpec } from '../weapons';

// How a bomb falls (claude/WEAPONS-PLAN.md section 5.4): a point mass pulled by gravity and slowed by drag that depends on Mach number, in the
// same wind as the jet. A retarded bomb opens its tail a fraction of a second after release, and its drag jumps (about ten times), so it lags well
// behind the jet and comes down steeply: that is what lets a low-level drop clear its own blast. The "pipper" the pilot flies onto the target is
// found by flying a copy of the bomb forward from the jet's present state, with the same drag and the same wind, until it meets the ground.
// Pure and deterministic.

export type FuzeSetting = 'instant' | 'delay';

/** How long a delay fuze waits after the bomb hits, seconds (estimated: the bomb buries itself first). */
export const DELAY_FUZE_S = 0.15;

export interface BombState {
  pos: Vec3;
  vel: Vec3;
  /** Seconds since it left the jet. */
  age: number;
}

export interface BombInFlight {
  id: string;
  weapon: WeaponSpec;
  st: BombState;
  fuze: FuzeSetting;
  stationId: string;
  /** Released by "jettison": never armed, so it lands as a dud. */
  safe: boolean;
  /** Arming time has passed (the fuze will work on impact). */
  armed: boolean;
  /** Set when a delay-fuzed bomb has hit and is buried, waiting to go off (seconds left). */
  buriedLeftS: number | null;
  /** How fast it came down on what it hit (m/s). */
  impactMs?: number;
  /** Which bomblet of a runway dispenser this is; the others are whole bombs. */
  bomblet?: { dud: boolean };
  /** The AI aircraft that dropped it (unset for the player's own bombs). */
  ownerId?: string;
  /** What an AI aircraft dropped it at. */
  aimUid?: string;
  /** When true, tracks the player WSO's active `laserSpot` instead of the dropping AI's own designator. */
  buddyLase?: boolean;
}

/** True once a retarded bomb's tail is open. */
export const tailOpen = (w: WeaponSpec, ageS: number): boolean => w.class === 'bomb-retarded' && ageS >= (w.aero?.retardDeployS ?? 0.4);

/** The drag coefficient now: the table for the plain shape, or the retarded table once the tail is open. */
export function bombCd(w: WeaponSpec, mach: number, ageS: number): number {
  const a = w.aero;
  if (!a) throw new Error(`${w.name} has no aero data, so it cannot fall.`);
  return lookup(tailOpen(w, ageS) && a.retardedCdMach ? a.retardedCdMach : a.cdMach, mach);
}

/** Advance a bomb by `dt` seconds (semi-implicit Euler: stable and accurate enough at 100 Hz, and at 20 Hz for the pipper). */
export function stepBomb(st: BombState, w: WeaponSpec, dt: number, wind: Vec3, deltaT = 0): void {
  const air = atmosphere(st.pos.z, deltaT);
  const rx = st.vel.x - wind.x;
  const ry = st.vel.y - wind.y;
  const rz = st.vel.z - wind.z;
  const v = Math.hypot(rx, ry, rz);
  let ax = 0;
  let ay = 0;
  let az = -G0;
  if (v > 0.01) {
    const cd = bombCd(w, v / air.soundSpeed, st.age);
    // The retarding tail's open vanes are much bigger than the bomb's body, so its table is measured on its own area.
    const area = tailOpen(w, st.age) ? w.aero!.retardedRefAreaM2 ?? w.aero!.refAreaM2 : w.aero!.refAreaM2;
    const k = (0.5 * air.density * v * cd * area) / w.physical.massKg; // drag acceleration per unit speed
    ax -= k * rx;
    ay -= k * ry;
    az -= k * rz;
  }
  st.vel.x += ax * dt;
  st.vel.y += ay * dt;
  st.vel.z += az * dt;
  st.pos.x += st.vel.x * dt;
  st.pos.y += st.vel.y * dt;
  st.pos.z += st.vel.z * dt;
  st.age += dt;
}

export interface ImpactForecast {
  pos: Vec3;
  /** Time of fall, seconds. */
  timeS: number;
  /** Speed at impact, m/s. */
  speedMs: number;
}

/**
 * Where a bomb released now, from `pos` with velocity `vel`, would land (null if it would not reach the ground within `maxS`). The ground is
 * found by stepping and then interpolating between the last two points, so the answer does not depend on the step size to the metre.
 */
export function forecastImpact(
  w: WeaponSpec, pos: Vec3, vel: Vec3, groundAt: (x: number, y: number) => number, windAt: (p: Vec3, t: number) => Vec3, t0 = 0, dt = 0.05, maxS = 120, deltaT = 0,
): ImpactForecast | null {
  const st: BombState = { pos: { ...pos }, vel: { ...vel }, age: 0 };
  for (let t = 0; t < maxS; t += dt) {
    const px = st.pos.x;
    const py = st.pos.y;
    const pz = st.pos.z;
    stepBomb(st, w, dt, windAt(st.pos, t0 + t), deltaT);
    const g = Math.max(0, groundAt(st.pos.x, st.pos.y));
    if (st.pos.z <= g) {
      // Between the last two points: how far along the step the height crossed the ground.
      const gPrev = Math.max(0, groundAt(px, py));
      const hPrev = pz - gPrev;
      const hNow = st.pos.z - g;
      const f = hPrev / Math.max(hPrev - hNow, 1e-6);
      const ix = px + (st.pos.x - px) * f;
      const iy = py + (st.pos.y - py) * f;
      return {
        pos: { x: ix, y: iy, z: Math.max(0, groundAt(ix, iy)) },
        timeS: t + dt * f,
        speedMs: Math.hypot(st.vel.x, st.vel.y, st.vel.z),
      };
    }
  }
  return null;
}
