import { atmosphere } from '../atmosphere';
import { lookup, type Table } from '../tables';
import { G0, add, clamp, cross, dot, length, scale, sub, type Vec3 } from '../vec';
import type { WeaponSpec } from '../weapons';

// How a missile flies (claude/WEAPONS-PLAN.md section 5): a point mass pushed by its motor, slowed by drag that depends on Mach number and on
// how hard it is turning, pulled by gravity, in the same wind as the jet. It can only turn as hard as its fins can push at its speed and height
// (high and slow it turns badly; low and fast its structure limits it), so it bleeds speed in turns and runs out of energy at long range.
// Guidance is proportional navigation: it turns at a multiple of the rate the line to the target turns, so it leads the target.

export interface MissileFlightSpec {
  launchMassKg: number;
  propellantKg: number;
  boostThrustN: number;
  boostTimeS: number;
  sustainThrustN: number;
  sustainTimeS: number;
  refAreaM2: number;
  cdMach: Table;
  cnAlphaPerRad: number;
  cnMax: number;
  maxG: number;
  navGain: number;
  maxFlightS: number;
  minSpeedMs: number;
  tauS?: number;
  apn?: boolean;
  loft?: { minRangeM: number; apexAngleDeg: number; diveRangeM: number };
}

/** The flight numbers from a weapon's data file (sensible defaults where an older file leaves them out). */
export function flightSpecOf(w: WeaponSpec): MissileFlightSpec {
  if (!w.motor || !w.aero || !w.guidance) throw new Error(`${w.name} has no motor, aero or guidance data, so it cannot fly.`);
  return {
    launchMassKg: w.physical.massKg,
    propellantKg: w.motor.propellantKg,
    boostThrustN: w.motor.boostThrustN,
    boostTimeS: w.motor.boostTimeS,
    sustainThrustN: w.motor.sustainThrustN,
    sustainTimeS: w.motor.sustainTimeS,
    refAreaM2: w.aero.refAreaM2,
    cdMach: w.aero.cdMach,
    cnAlphaPerRad: w.aero.cnAlphaPerRad ?? 20,
    cnMax: w.aero.cnMax ?? 10,
    maxG: w.aero.maxG,
    navGain: w.guidance.navGain,
    maxFlightS: w.guidance.maxFlightS,
    minSpeedMs: w.guidance.minSpeedMs ?? 150,
    tauS: w.guidance.tauS,
    apn: w.guidance.apn,
    loft: w.guidance.loft,
  };
}

export interface MissileFlightState {
  pos: Vec3;
  vel: Vec3;
  massKg: number;
  /** Seconds since launch. */
  t: number;
  motorOn: boolean;
  /** Achieved lateral acceleration perpendicular to velocity (m/s2), smoothed by autopilot/airframe lag. */
  latAccel?: Vec3;
  /** Latest values, for the HUD, the tests and the trail. */
  mach: number;
  gLoad: number;
  speedMs: number;
}

export function newMissileFlight(spec: MissileFlightSpec, pos: Vec3, vel: Vec3): MissileFlightState {
  return { pos: { ...pos }, vel: { ...vel }, massKg: spec.launchMassKg, t: 0, motorOn: true, latAccel: { x: 0, y: 0, z: 0 }, mach: 0, gLoad: 0, speedMs: length(vel) };
}

/** Motor thrust (N) and propellant burn rate (kg/s) at time t: boost, sustain, then coast, with altitude nozzle pressure-thrust gain. */
export function thrustAt(spec: MissileFlightSpec, t: number, airDelta = 0.5): { thrustN: number; burnKgS: number } {
  const impulse = spec.boostThrustN * spec.boostTimeS + spec.sustainThrustN * spec.sustainTimeS;
  const kgPerNs = impulse > 0 ? spec.propellantKg / impulse : 0;
  const vacGain = 1 + 0.08 * (0.5 - clamp(airDelta, 0, 1.2));
  if (t < spec.boostTimeS) return { thrustN: spec.boostThrustN * vacGain, burnKgS: spec.boostThrustN * kgPerNs };
  if (t < spec.boostTimeS + spec.sustainTimeS) return { thrustN: spec.sustainThrustN * vacGain, burnKgS: spec.sustainThrustN * kgPerNs };
  return { thrustN: 0, burnKgS: 0 };
}

/** Hardest sideways acceleration the missile can make now (m/s2): its fins' limit at this dynamic pressure, or its structure's. */
export function maxTurnAccel(spec: MissileFlightSpec, s: MissileFlightState, wind: Vec3 = { x: 0, y: 0, z: 0 }, deltaT = 0): number {
  const air = atmosphere(s.pos.z, deltaT);
  const v = length(sub(s.vel, wind));
  const q = 0.5 * air.density * v * v;
  return Math.min(spec.maxG * G0, (spec.cnMax * q * spec.refAreaM2) / s.massKg);
}

/**
 * Advance by `dt` seconds. `command` is the acceleration guidance asks for (world axes); only its part square to the flight path is used, and it
 * is limited to what the fins can do. Mutates the state.
 */
export function stepMissileFlight(spec: MissileFlightSpec, s: MissileFlightState, command: Vec3, wind: Vec3, dt: number, deltaT = 0): void {
  const air = atmosphere(s.pos.z, deltaT);
  const vAir = sub(s.vel, wind);
  const v = Math.max(length(vAir), 1);
  const vHat = scale(vAir, 1 / v);
  const q = 0.5 * air.density * v * v;
  const mach = v / air.soundSpeed;
  // Sideways: what was asked, square to the flight path, limited by fins/structure and smoothed by first-order autopilot lag.
  let sideCmd = sub(command, scale(vHat, dot(command, vHat)));
  const ask = length(sideCmd);
  const limit = Math.min(spec.maxG * G0, (spec.cnMax * q * spec.refAreaM2) / s.massKg);
  if (ask > limit && ask > 1e-9) sideCmd = scale(sideCmd, limit / ask);
  const tau = spec.tauS ?? 0.20;
  const prev = s.latAccel ?? { x: 0, y: 0, z: 0 };
  const prevPerp = sub(prev, scale(vHat, dot(prev, vHat)));
  const lagA = tau > 1e-4 ? 1 - Math.exp(-dt / tau) : 1;
  let side = add(scale(prevPerp, 1 - lagA), scale(sideCmd, lagA));
  const sideLen = length(side);
  if (sideLen > limit && sideLen > 1e-9) side = scale(side, limit / sideLen);
  const sideA = length(side);
  s.latAccel = side;
  // Drag: the table's value plus the drag of turning (the normal force tilted back by the angle of attack it needs).
  const cn = (s.massKg * sideA) / Math.max(q * spec.refAreaM2, 1e-6);
  const alpha = cn / spec.cnAlphaPerRad;
  const cd = lookup(spec.cdMach, mach) + cn * alpha;
  const dragN = q * spec.refAreaM2 * cd;
  const { thrustN, burnKgS } = thrustAt(spec, s.t, air.delta);
  const along = (thrustN - dragN) / s.massKg;
  const accel = add(add(scale(vHat, along), side), { x: 0, y: 0, z: -G0 });
  s.vel = add(s.vel, scale(accel, dt));
  s.pos = add(s.pos, scale(s.vel, dt));
  s.massKg = Math.max(spec.launchMassKg - spec.propellantKg, s.massKg - burnKgS * dt);
  s.t += dt;
  s.motorOn = thrustN > 0;
  s.mach = mach;
  s.gLoad = sideA / G0;
  s.speedMs = length(s.vel);
}

/**
 * Proportional navigation (Pure PN with optional Augmented PN target-acceleration feedforward): accelerate square to the flight path at
 * navGain x closing speed x the line-of-sight turn rate, plus enough upward push to cancel gravity's sideways pull (so a missile flying a
 * straight line does not sag). `losDir` unit vector to the target, `losRate` its turn rate (rad/s, world axes), `closingMs` an estimate of
 * the closing speed (a heat-seeker does not measure range, so its own speed is used).
 */
export function pnCommand(
  navGain: number,
  losDir: Vec3,
  losRate: Vec3,
  closingMs: number,
  vel: Vec3,
  opts?: { targetAccel?: Vec3 | null; apnGain?: number },
): Vec3 {
  const v = length(vel) || 1;
  const vHat = scale(vel, 1 / v);
  const refDir = dot(vHat, losDir) > 0.25 ? vHat : losDir;
  let pn = scale(cross(losRate, refDir), navGain * closingMs);
  if (opts?.apnGain && opts.apnGain > 0 && opts.targetAccel) {
    const aMag = length(opts.targetAccel);
    const maxA = 9 * G0;
    const aClamped = aMag > maxA && aMag > 1e-9 ? scale(opts.targetAccel, maxA / aMag) : opts.targetAccel;
    const aTPerp = sub(aClamped, scale(losDir, dot(aClamped, losDir)));
    pn = add(pn, scale(aTPerp, 0.5 * navGain * opts.apnGain));
  }
  const g = { x: 0, y: 0, z: -G0 };
  const gSide = sub(g, scale(vHat, dot(g, vHat)));
  return sub(pn, gSide);
}

/** Closest approach of two points moving in straight lines over one step: time in [0, dt] and the distance then. */
export function closestApproach(relPos: Vec3, relVel: Vec3, dt: number): { t: number; distanceM: number } {
  const vv = dot(relVel, relVel);
  const t = vv > 1e-12 ? Math.max(0, Math.min(dt, -dot(relPos, relVel) / vv)) : 0;
  return { t, distanceM: length(add(relPos, scale(relVel, t))) };
}
