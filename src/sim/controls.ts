import type { AircraftSpec } from './aircraft';
import { alphaForLift, flapEffect } from './aero';
import { DEG, G0, clamp, lerp, smoothstep } from './vec';
import { lookup, type Table } from './tables';

// Pilot inputs and the flight control system ("stability assist").
//
// With assist ON the stick commands manoeuvres, not surface angles:
//   pitch stick  -> load factor, relative to what is needed to hold the current flight path
//                   (stick centred = hold flight path, so no trim is needed)
//   roll stick   -> roll rate
//   rudder       -> a sideslip-nulling yaw damper with the pedals added on top
// An angle-of-attack limiter and the g limits from aircraft.json are built in.
// At low speed and on the ground the controls fade to direct stick-to-surface so the aircraft can rotate.

/** Lowest angle of attack the assist will command (negative-g and push-over limit). */
const ALPHA_MIN = -20 * DEG;

/** Load-factor reference against cos(bank) below 60 degrees of bank (above that it is 1 / cos(bank)). */
const BANK_FACTOR: Table = [[-1, 0], [-0.5, 0], [0, 1], [0.5, 2]];

/**
 * The load factor (g) that holds the flight path steady at this bank angle and climb angle: 1 g wings level, 2 g at 60 degrees of bank.
 * Past 60 degrees it fades to zero as the aircraft goes inverted, so rolling through the inverted part of a roll does not pull the nose
 * into the ground. With the assist on, the stick commands load factor relative to this (stick centred = this value), and the terrain-following
 * autopilot uses the same number to turn a wanted flight-path rate into a stick position.
 */
export function holdLoadFactor(roll: number, gamma: number): number {
  const cosPhi = Math.cos(roll);
  const bankFactor = cosPhi >= 0.5 ? 1 / cosPhi : lookup(BANK_FACTOR, cosPhi);
  return clamp(Math.cos(gamma) * bankFactor, -1, 3.5);
}

export interface ControlInput {
  /** Pitch stick, -1..1. Positive = pull (nose up). */
  pitch: number;
  /** Roll stick, -1..1. Positive = roll right. */
  roll: number;
  /** Rudder pedals and nose wheel steering, -1..1. Positive = right. */
  yaw: number;
  /** Throttle lever, 0..1. Above the reheat detent the afterburners light. */
  throttle: number;
  /** Wheel brakes, 0..1. */
  brake: number;
  parkingBrake: boolean;
  gearDown: boolean;
  /** Flap detent index (0 = UP). */
  flapSetting: number;
  /** Stability assist on or off. */
  assist: boolean;
}

export const neutralInput = (): ControlInput => ({
  pitch: 0,
  roll: 0,
  yaw: 0,
  throttle: 0,
  brake: 0,
  parkingBrake: false,
  gearDown: true,
  flapSetting: 0,
  assist: true,
});

export interface FlightData {
  tas: number;
  mach: number;
  qbar: number;
  alpha: number;
  beta: number;
  /** Body rates, rad/s. */
  p: number;
  q: number;
  r: number;
  /** Flight path angle (rad, climb positive) and bank angle (rad). */
  gamma: number;
  roll: number;
  /** Pitch attitude (rad, nose up positive). */
  pitch: number;
  /** Measured load factor (g) along the body vertical axis. */
  nz: number;
  massKg: number;
  thrustN: number;
  flapPos: number;
  /** Seconds since the wheels left the ground (0 while on the ground). */
  airTime: number;
  groundSpeed: number;
}

export interface SurfaceCommand {
  /** Target surface angles in radians (same sign conventions as aircraft.ts). */
  elevator: number;
  aileron: number;
  rudder: number;
  /** Nose wheel target angle, radians. */
  steer: number;
  /** New value for the load-factor integrator. */
  nzInt: number;
}

export function commandSurfaces(spec: AircraftSpec, fd: FlightData, input: ControlInput, nzInt: number, dt: number): SurfaceCommand {
  const as = spec.assist;
  const c = spec.controls;
  const a = spec.aero;
  const g = spec.geometry;
  const eMax = c.elevatorLimitDeg * DEG;
  const aMax = c.aileronLimitDeg * DEG;
  const rMax = c.rudderLimitDeg * DEG;
  const V = Math.max(fd.tas, 1);

  // How much of the flight control system is in charge (0 = direct, 1 = fully assisted).
  const lam = input.assist ? smoothstep(as.blendStartMs, as.fullAuthorityMs, V) * smoothstep(0, 1.5, fd.airTime) : 0;

  // ---- Pitch ----
  const eDirect = -input.pitch * as.directElevatorFraction * eMax + as.directPitchDamper * fd.q;
  let eAssist = 0;
  let nzIntOut = nzInt;
  if (lam > 0.001 && fd.qbar > 500) {
    // Load factor that holds the flight path level for the current bank angle (see holdLoadFactor).
    const nRef = holdLoadFactor(fd.roll, fd.gamma);
    const nUp = as.nzMax - nRef;
    const nDown = nRef - as.nzMin;
    const nCmdPilot = input.pitch >= 0 ? nRef + input.pitch * nUp : nRef + input.pitch * nDown;
    const nCmd = clamp(nCmdPilot + nzInt, as.nzMin, as.nzMax);
    const weight = fd.massKg * G0;
    const liftNeeded = nCmd * weight - fd.thrustN * Math.sin(fd.alpha);
    const clCmd = liftNeeded / (fd.qbar * g.wingAreaM2);
    const aLim = as.alphaLimitDeg * DEG;
    const alphaCmd = alphaForLift(spec, fd.mach, fd.flapPos, clCmd, ALPHA_MIN, aLim);
    const cmdFlap = flapEffect(spec, fd.flapPos).dCm;
    const cmDe = lookup(a.cmDeltaEPerRad, fd.mach);
    const cmAlpha = lookup(a.cmAlphaPerRad, fd.mach);
    const eFeedForward = -(a.cm0 + cmAlpha * alphaCmd + cmdFlap) / cmDe;
    eAssist = eFeedForward + as.gainAlpha * (fd.alpha - alphaCmd) + as.gainPitchRate * fd.q;
    // Integrator trims out any steady error in load factor (model mismatch, thrust effects).
    if (alphaCmd < aLim - 0.002 && alphaCmd > ALPHA_MIN + 0.002) {
      nzIntOut = clamp(nzInt + as.gainNzIntegral * (nCmdPilot - fd.nz) * dt, -0.6, 0.6);
    }
  } else {
    nzIntOut = lerp(nzInt, 0, 0.1);
  }
  // Tail-strike protection: on the runway the assist pushes the nose back down past the limit attitude. It fades out
  // over the first 1.5 s of flight so it never fights a climb.
  let eProtect = 0;
  if (input.assist) {
    const onGround = 1 - smoothstep(0, 1.5, fd.airTime);
    const excess = Math.max(0, fd.pitch - as.groundPitchLimitDeg * DEG);
    if (excess > 0) eProtect = onGround * (excess * 8 + Math.max(fd.q, 0) * 0.8);
  }
  const elevator = clamp(lerp(eDirect, eAssist, lam) + eProtect, -eMax, eMax);

  // ---- Roll ----
  const aDirect = input.roll * as.directAileronFraction * aMax - as.directRollDamper * fd.p;
  const pCmd = input.roll * as.rollRateMaxDegPerS * DEG;
  const pHatCmd = (pCmd * g.spanM) / (2 * Math.max(V, 20));
  const aFF = -(a.clP * pHatCmd) / a.clDeltaAPerRad;
  const aAssist = aFF + as.gainRollRate * (pCmd - fd.p);
  const aileron = clamp(lerp(aDirect, aAssist, lam), -aMax, aMax);

  // ---- Yaw ----
  const pedal = input.yaw * as.directRudderFraction * rMax;
  const rDirect = pedal + as.directYawDamper * fd.r;
  const rAssist = pedal + as.gainYawRate * fd.r - as.gainSideslip * fd.beta;
  const rudder = clamp(lerp(rDirect, rAssist, lam), -rMax, rMax);

  // ---- Nose wheel steering (only matters on the ground; authority fades with speed) ----
  const steerAuthority = Math.max(0.12, 1 - fd.groundSpeed / spec.gear.steerFadeSpeedMs);
  const steer = input.yaw * spec.gear.maxSteerDeg * DEG * steerAuthority;

  return { elevator, aileron, rudder, steer, nzInt: nzIntOut };
}
