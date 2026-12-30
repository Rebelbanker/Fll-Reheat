import type { AircraftSpec } from './aircraft';
import { alphaForLift, dampMachScale, flapEffect, liftCoefficient, rollMachScale, rudderMachScale } from './aero';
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

/** Share of the gain at which the automatic rudder trim would start to swing the nose by itself: low enough to stay calm with slow actuators and heavy stores. */
const RUDDER_TRIM_MARGIN = 0.2;
/** Fastest the rudder trim ever works, radians of rudder per second for each radian of sideslip. */
const RUDDER_TRIM_MAX = 1.4;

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
  /** Airbrake / speedbrake deployed (S). */
  speedBrake?: boolean;
  /** Stability assist on or off. */
  assist: boolean;
  /** Full-envelope flight computer (joystick players): it resists too much angle of attack but does not prevent a departure. Missing = guarded. */
  fullEnvelope?: boolean;
  /**
   * AI pilots only: the load factor (g) wanted, in place of what the pitch stick would ask for. The g limits and the angle-of-attack
   * limiter still apply. Needs assist on. Leave undefined for a human pilot.
   */
  nzCommand?: number;
  /** True while the autopilot holds a heading, height or attitude, so nothing else tries to hold the flight path as well. */
  autopilotEngaged?: boolean;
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
  speedBrake: false,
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
  /** The g limit with what is carried now (gLoad.ts). */
  nzMax: number;
  massKg: number;
  thrustN: number;
  flapPos: number;
  /** Seconds since the wheels left the ground (0 while on the ground). */
  airTime: number;
  groundSpeed: number;
  /** Share of the clean stall angle left with ice on the wing (1 = clean). */
  iceScale: number;
  /** Share of the flap lift the engines are blowing now (aero.ts flapBlow). */
  flapBlow: number;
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
  /** New value for the automatic sideslip-nulling rudder trim integrator (radians). */
  betaInt: number;
}

/** The angle of attack (radians) the flight computer allows on a clean wing. In full-envelope mode a stick held well back gets a few degrees more. */
const alphaLimit = (spec: AircraftSpec, input: ControlInput): number =>
  (spec.assist.alphaLimitDeg + (input.fullEnvelope ? (spec.aero.highAlpha?.fullEnvelopeExtraDeg ?? 0) * smoothstep(0.5, 0.95, input.pitch) : 0)) * DEG;

/**
 * How fast the automatic rudder trim may work. An integrator on sideslip takes damping out of the nose's side-to-side swing, and a slow or
 * heavy jet has little to spare: above (yaw damping x yaw stiffness / rudder power) the swing grows by itself, whatever the pilot does.
 * So the gain follows that limit for the present speed, height and weight.
 */
export function rudderTrimGain(spec: AircraftSpec, fd: Pick<FlightData, 'tas' | 'mach' | 'qbar' | 'massKg'>): number {
  const a = spec.aero;
  const as = spec.assist;
  const g = spec.geometry;
  const V = Math.max(fd.tas, 20);
  const izz = spec.mass.inertiaKgM2.izz * Math.max(0.4, fd.massKg / spec.mass.referenceMassKg);
  const qS = fd.qbar * g.wingAreaM2;
  const rudder = Math.max(0.005, Math.abs(a.cnDeltaRPerRad) * rudderMachScale(fd.mach));
  const swing = (qS * g.spanM) / izz;
  const damping =
    swing * ((Math.abs(a.cnR) * dampMachScale(fd.mach) * g.spanM) / (2 * V) + rudder * as.gainYawRate) + (qS * Math.abs(a.cyBetaPerRad)) / (fd.massKg * V);
  const stiffness = Math.max(0, lookup(a.cnBetaPerRad, fd.mach)) + rudder * as.gainSideslip;
  return Math.min(RUDDER_TRIM_MAX, (RUDDER_TRIM_MARGIN * damping * stiffness) / rudder);
}

export function commandSurfaces(
  spec: AircraftSpec,
  fd: FlightData,
  input: ControlInput,
  nzInt: number,
  dt: number,
  betaInt = 0,
): SurfaceCommand {
  const as = spec.assist;
  const nzMax = fd.nzMax;
  const c = spec.controls;
  const a = spec.aero;
  const g = spec.geometry;
  const eMax = c.elevatorLimitDeg * DEG;
  const aMax = c.aileronLimitDeg * DEG;
  const rMax = c.rudderLimitDeg * DEG;
  const V = Math.max(fd.tas, 1);

  // How much of the flight control system is in charge (0 = direct, 1 = fully assisted).
  const lam = input.assist ? smoothstep(as.blendStartMs, as.fullAuthorityMs, V) * smoothstep(0, 1.5, fd.airTime) : 0;
  const massRatio = Math.max(0.4, fd.massKg / spec.mass.referenceMassKg);
  const ixx = spec.mass.inertiaKgM2.ixx * massRatio;
  const iyy = spec.mass.inertiaKgM2.iyy * massRatio;
  const izz = spec.mass.inertiaKgM2.izz * massRatio;
  const qS = fd.qbar * g.wingAreaM2;

  // ---- Pitch ----
  const eDirect = -input.pitch * as.directElevatorFraction * eMax + as.directPitchDamper * fd.q;
  let eAssist = 0;
  let nzIntOut = nzInt;
  if (lam > 0.001 && fd.qbar > 500) {
    // Load factor that holds the flight path level for the current bank angle (see holdLoadFactor).
    const nRef = holdLoadFactor(fd.roll, fd.gamma);
    const weight = fd.massKg * G0;
    const aLim = alphaLimit(spec, input) * fd.iceScale;
    // At low speed, scale negative/positive g command smoothly to what the wing can sustain without wild AoA swings or rate-limit PIO,
    // while keeping full nominal g-scaling above ~340 kt (including TFR cruise and high-speed combat).
    const clMax = liftCoefficient(spec, fd.mach, aLim, fd.flapPos, 1, fd.flapBlow);
    const nAvailUp = (clMax * qS + fd.thrustN * Math.sin(aLim)) / weight;
    const lowUp = Math.min(nzMax - nRef, Math.max(0.9, (nAvailUp - nRef) * 1.15));
    const nUp = lerp(lowUp, nzMax - nRef, smoothstep(70, 175, V));
    const nDown = Math.max(1.2, (nRef - as.nzMin) * lerp(0.32, 1, smoothstep(70, 185, V)));
    const nCmdPilot = input.nzCommand ?? (input.pitch >= 0 ? nRef + input.pitch * nUp : nRef + input.pitch * nDown);
    const nCmd = clamp(nCmdPilot + nzInt, as.nzMin, nzMax);
    const liftNeeded = nCmd * weight - fd.thrustN * Math.sin(fd.alpha);
    const clCmd = liftNeeded / qS;
    const alphaCmd = alphaForLift(spec, fd.mach, fd.flapPos, clCmd, ALPHA_MIN, aLim, fd.flapBlow);
    // Use the AoA-limited achievable load factor for qCmd so pitch-rate tracking never pulls past alphaLimitDeg.
    const clLimited = liftCoefficient(spec, fd.mach, alphaCmd, fd.flapPos, 1, fd.flapBlow);
    const nLimited = clamp((clLimited * qS + fd.thrustN * Math.sin(alphaCmd)) / weight, as.nzMin, nzMax);
    const cmdFlap = flapEffect(spec, fd.flapPos).dCm;
    const cmDe = lookup(a.cmDeltaEPerRad, fd.mach);
    const cmAlpha = lookup(a.cmAlphaPerRad, fd.mach);
    // Steady body pitch rate matching the achievable load factor and coordinated bank turn (zero wings-level at 1g).
    const cosPhi = Math.cos(fd.roll);
    const qTurn = cosPhi >= 0.5 ? (G0 * Math.cos(fd.gamma) * (1 / cosPhi - cosPhi)) / Math.max(V, 40) : 0;
    const qCmd = clamp(qTurn + (G0 * (nLimited - nRef)) / Math.max(V, 40), -0.35, 0.55);
    const qHatCmd = (qCmd * g.meanChordM) / (2 * Math.max(V, 20));
    // C* / Pitch-Rate Command Attitude-Hold (RCAH) law:
    // 1. Cancel the airframe's own static pitch restoring spring (cmAlpha * fd.alpha) so releasing the stick stops
    //    the nose dead where the pilot pointed it instead of snapping back (eliminates pitch-attitude dropback PIO).
    // 2. Track qCmd with a dynamic-pressure-scheduled rate loop (bandwidth ~6 rad/s, well inside the 16.7 rad/s actuator).
    // 3. Blend a gentle, overdamped AoA/g restoring term (very soft at approach speed, crisper at cruise/combat) plus
    //    firm AoA envelope protection near alphaLimitDeg / ALPHA_MIN.
    const mDeAbs = Math.max(0.5, (qS * g.meanChordM * Math.abs(cmDe)) / iyy);
    const mQAbs = (qS * g.meanChordM * Math.abs(a.cmQ) * g.meanChordM) / (2 * Math.max(V, 20) * iyy);
    const pitchBw = 7.6 * clamp(as.gainPitchRate / 0.55, 0.75, 1.25);
    const kQ = clamp((pitchBw - mQAbs) / mDeAbs, 0.08, 1.45);
    const alphaScale = clamp(as.gainAlpha / 1.3, 0.7, 1.3);
    const cStarSpeed = smoothstep(105, 195, V);
    const desiredW2 = lerp(3.4, 12.5, cStarSpeed) * alphaScale;
    const kAlpha = clamp(desiredW2 / mDeAbs, 0.14, 1.45);
    const margin = 2.0 * DEG;
    let alphaProtect = 0;
    if (fd.alpha > aLim - margin) {
      alphaProtect = clamp((10.0 / mDeAbs) * (fd.alpha - (aLim - margin)), 0, 0.35);
    } else if (fd.alpha < ALPHA_MIN + margin) {
      alphaProtect = clamp((10.0 / mDeAbs) * (fd.alpha - (ALPHA_MIN + margin)), -0.35, 0);
    }
    const eTrim = -(a.cm0 + (a.cm0Mach ? lookup(a.cm0Mach, fd.mach) : 0) + cmAlpha * fd.alpha + cmdFlap + a.cmQ * dampMachScale(fd.mach) * qHatCmd) / cmDe;
    const alphaErr = clamp(fd.alpha - alphaCmd, -0.25, 0.25);
    eAssist = eTrim + kAlpha * alphaErr + alphaProtect + kQ * (fd.q - qCmd);
    // Integrator trims out steady 1g / banked-turn error once settled with stick centred; freezes during pilot transients to prevent windup PIO.
    if (
      alphaCmd < aLim - 0.002 &&
      alphaCmd > ALPHA_MIN + 0.002 &&
      Math.abs(input.pitch) < 0.06 &&
      Math.abs(fd.q - qCmd) < 0.14 &&
      Math.abs(fd.alpha - alphaCmd) < 0.08
    ) {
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
    // A nose that is coming up fast is caught early, about three quarters of a second ahead of the limit.
    const excess = Math.max(0, fd.pitch + 0.75 * Math.max(0, fd.q - 6 * DEG) - as.groundPitchLimitDeg * DEG);
    if (excess > 0) eProtect = onGround * (excess * 8 + Math.max(fd.q, 0) * 0.8);
  }
  const elevator = clamp(lerp(eDirect, eAssist, lam) + eProtect, -eMax, eMax);

  // ---- Roll ----
  const aDirect = input.roll * as.directAileronFraction * aMax - as.directRollDamper * fd.p;
  // Guarded: near the stall the computer slows the roll, because rolling while pulling hard is what throws the nose sideways.
  const rollEase = a.highAlpha && !input.fullEnvelope ? 1 - 0.7 * smoothstep((as.alphaLimitDeg - 7) * DEG, as.alphaLimitDeg * DEG, Math.hypot(fd.alpha, fd.beta) / fd.iceScale) : 1;
  const pCmd = input.roll * rollEase * as.rollRateMaxDegPerS * DEG;
  const pHatCmd = (pCmd * g.spanM) / (2 * Math.max(V, 20));
  const rScale = rollMachScale(fd.mach);
  const aFF = -(a.clP * rScale * pHatCmd) / Math.max(0.02, a.clDeltaAPerRad * rScale);
  // Pole-placed roll-rate gain scheduled by actual roll control power L_da: crisp stop at low speed, zero actuator-lag bounce at high speed.
  const lDa = Math.max(0.5, (qS * g.spanM * a.clDeltaAPerRad * rScale) / ixx);
  const lPAbs = (qS * g.spanM * Math.abs(a.clP * rScale) * g.spanM) / (2 * Math.max(V, 20) * ixx);
  const rollBw = 6.5 * clamp(as.gainRollRate / 0.3, 0.7, 1.3);
  const kP = clamp((rollBw - lPAbs) / lDa, 0.06, 0.55);
  const aAssist = aFF + kP * (pCmd - fd.p);
  const aileron = clamp(lerp(aDirect, aAssist, lam), -aMax, aMax);

  // ---- Yaw ----
  // Signs differ: input.yaw + is the RIGHT pedal, rudder + is trailing edge LEFT (nose left), so a right pedal needs a negative rudder.
  const pedal = -input.yaw * as.directRudderFraction * rMax;
  const rDirect = pedal + as.directYawDamper * fd.r;
  const rSteady = Math.abs(fd.roll) > 5 * DEG ? clamp((G0 * Math.cos(fd.gamma) * Math.sin(fd.roll)) / Math.max(V, 40), -0.5, 0.5) : 0;
  let betaIntOut = betaInt;
  if (lam > 0.001 && fd.qbar > 500) {
    if (Math.abs(input.yaw) < 0.05) {
      // Automatically trims out steady asymmetric yaw (single-pylon drag, engine-out thrust/windmilling) for players without rudder pedals.
      betaIntOut = clamp(betaInt - rudderTrimGain(spec, fd) * fd.beta * dt, -0.75 * rMax, 0.75 * rMax);
    }
  } else {
    betaIntOut = lerp(betaInt, 0, 0.1);
  }
  const rAssist = pedal + betaIntOut + as.gainYawRate * (fd.r - rSteady) - as.gainSideslip * fd.beta;
  const rudder = clamp(lerp(rDirect, rAssist, lam), -rMax, rMax);

  // ---- Nose wheel steering (only matters on the ground; authority fades with speed) ----
  const steerAuthority = Math.max(0.12, 1 - fd.groundSpeed / spec.gear.steerFadeSpeedMs);
  const steer = input.yaw * spec.gear.maxSteerDeg * DEG * steerAuthority;

  return { elevator, aileron, rudder, steer, nzInt: nzIntOut, betaInt: betaIntOut };
}
