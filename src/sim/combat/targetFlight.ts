import { atmosphere, calibratedAirspeed } from '../atmosphere';
import { attitudeFromEuler } from '../attitude';
import { G0, length, type Quat, type Vec3 } from '../vec';

// How a practice target flies (claude/WEAPONS-PLAN.md section 8): a racetrack, two long straight legs joined by level half-circle turns, at a
// set indicated airspeed and height. Position is an exact function of the distance flown round the track, so a damaged target can slow down
// without jumping. When it is destroyed it leaves the track and falls.

export const KT_TO_MS = 0.514444;

/** True airspeed (m/s) for an indicated (calibrated) airspeed in knots at a height, in the standard atmosphere. */
export function tasFromKias(kias: number, altitudeM: number): number {
  const key = kias * 1e6 + altitudeM;
  const known = tasMemo.get(key);
  if (known !== undefined && known.kias === kias && known.altitudeM === altitudeM) return known.tas;
  const tas = searchTas(kias, altitudeM);
  if (tasMemo.size > 200) tasMemo.clear();
  tasMemo.set(key, { kias, altitudeM, tas });
  return tas;
}

// Aircraft on a patrol track ask for the same speed and height 100 times a second.
const tasMemo = new Map<number, { kias: number; altitudeM: number; tas: number }>();

function searchTas(kias: number, altitudeM: number): number {
  const air = atmosphere(altitudeM);
  const cas = kias * KT_TO_MS;
  let lo = 0;
  let hi = 3;
  for (let i = 0; i < 50; i++) {
    const mid = 0.5 * (lo + hi);
    if (calibratedAirspeed(mid, air.pressure) < cas) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi) * air.soundSpeed;
}

export interface Racetrack {
  /** Middle of the first leg (where it crosses the player's path). */
  px: number;
  py: number;
  /** Heading of the first leg, radians (0 = north, clockwise). */
  headingRad: number;
  legM: number;
  turnRadiusM: number;
  z: number;
  /** Turns to the right (true) or left. */
  right: boolean;
}

/** Turn radius for a level turn at a bank angle. */
export const turnRadius = (speedMs: number, bankDeg = 25): number => (speedMs * speedMs) / (G0 * Math.tan((bankDeg * Math.PI) / 180));

export const trackLength = (r: Racetrack): number => 2 * r.legM + 2 * Math.PI * r.turnRadiusM;

/** Position, velocity direction and attitude at distance `s` round the track, flying at `speedMs`. */
export function racetrackState(r: Racetrack, s: number, speedMs: number): { pos: Vec3; vel: Vec3; q: Quat } {
  const L = trackLength(r);
  let d = ((s % L) + L) % L;
  const hx = Math.sin(r.headingRad);
  const hy = Math.cos(r.headingRad);
  const side = r.right ? 1 : -1;
  const nx = hy * side; // to the turn side of the first leg
  const ny = -hx * side;
  const ax = r.px - (hx * r.legM) / 2;
  const ay = r.py - (hy * r.legM) / 2;
  const bx = r.px + (hx * r.legM) / 2;
  const by = r.py + (hy * r.legM) / 2;
  const R = r.turnRadiusM;
  const bank = Math.atan((speedMs * speedMs) / (G0 * R)) * side;
  const arc = Math.PI * R;
  const at = (x: number, y: number, dirX: number, dirY: number, roll: number) => ({
    pos: { x, y, z: r.z },
    vel: { x: dirX * speedMs, y: dirY * speedMs, z: 0 },
    q: attitudeFromEuler(Math.atan2(dirX, dirY), 0, roll),
  });
  if (d < r.legM) return at(ax + hx * d, ay + hy * d, hx, hy, 0);
  d -= r.legM;
  if (d < arc) {
    // Half circle round the centre beside B.
    const cx = bx + nx * R;
    const cy = by + ny * R;
    const a = d / R; // angle turned
    const ox = -nx * Math.cos(a) + hx * Math.sin(a);
    const oy = -ny * Math.cos(a) + hy * Math.sin(a);
    const dx = hx * Math.cos(a) + nx * Math.sin(a);
    const dy = hy * Math.cos(a) + ny * Math.sin(a);
    return at(cx + ox * R, cy + oy * R, dx, dy, bank);
  }
  d -= arc;
  if (d < r.legM) return at(bx + nx * 2 * R - hx * d, by + ny * 2 * R - hy * d, -hx, -hy, 0);
  d -= r.legM;
  const cx = ax + nx * R;
  const cy = ay + ny * R;
  const a = Math.min(d / R, Math.PI);
  const ox = nx * Math.cos(a) - hx * Math.sin(a);
  const oy = ny * Math.cos(a) - hy * Math.sin(a);
  const dx = -hx * Math.cos(a) - nx * Math.sin(a);
  const dy = -hy * Math.cos(a) - ny * Math.sin(a);
  return at(cx + ox * R, cy + oy * R, dx, dy, bank);
}

/** A destroyed aircraft falling: it keeps its momentum, drag slows it, it noses over and rolls until it hits the ground. */
export interface FallState {
  vel: Vec3;
  rollRad: number;
  rollRateRadS: number;
  timeS: number;
}

/** Drag on a falling wreck: about 100 m/s straight down at the end (estimated). */
const WRECK_TERMINAL_MS = 100;

export function stepFall(f: FallState, pos: Vec3, dt: number): { pos: Vec3; q: Quat } {
  const v = length(f.vel);
  const k = G0 / (WRECK_TERMINAL_MS * WRECK_TERMINAL_MS);
  const drag = k * v;
  f.vel = { x: f.vel.x - drag * f.vel.x * dt, y: f.vel.y - drag * f.vel.y * dt, z: f.vel.z - (G0 + drag * f.vel.z) * dt };
  f.rollRad += f.rollRateRadS * dt;
  f.timeS += dt;
  const p = { x: pos.x + f.vel.x * dt, y: pos.y + f.vel.y * dt, z: pos.z + f.vel.z * dt };
  const hs = Math.hypot(f.vel.x, f.vel.y);
  const heading = Math.atan2(f.vel.x, f.vel.y);
  const pitch = Math.atan2(f.vel.z, Math.max(hs, 1e-6));
  return { pos: p, q: attitudeFromEuler(heading, pitch, f.rollRad) };
}
