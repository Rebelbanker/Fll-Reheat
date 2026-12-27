import type { AircraftSpec, FlapSetting } from './aircraft';
import type { AirState } from './atmosphere';
import { DEG, Vec3, clamp, smoothstep } from './vec';
import { lookup } from './tables';
import { partsDrag, partsLift, partsPitchMoment } from './aeroParts';

// Aerodynamic forces and moments in body axes (x forward, y right, z down).
// Coefficient-based, in the classic style: lift and drag from alpha and Mach, side force and moments
// from sideslip, body rates and control surface deflections. All numbers come from aircraft.json.

export interface Surfaces {
  /** Radians, positive = trailing edge down. */
  elevator: number;
  /** Radians, positive = roll right. */
  aileron: number;
  /** Radians, positive = trailing edge left. */
  rudder: number;
}

export interface AeroInput {
  /** The aircraft's velocity relative to the air, in body axes (m/s). */
  vAirBody: Vec3;
  omegaBody: Vec3;
  air: AirState;
  flapPos: number;
  gearPos: number;
  speedBrakePos?: number;
  surfaces: Surfaces;
  /** Share of the flaps' lift given by the engine air blown over them (see flapBlow). Missing = 1. */
  flapBlow?: number;
  /** Optional parasite drag offset (e.g., airframe icing accretion). */
  extraCd0?: number;
  /** Optional stall angle/CLmax multiplier in 0..1 (e.g., airframe icing reduces stall alpha). */
  clMaxScale?: number;
  /** Height above ground/sea (metres) for aerodynamic ground effect. */
  heightAglM?: number;
}

export interface AeroOutput {
  forceBody: Vec3;
  momentBody: Vec3;
  alpha: number;
  beta: number;
  mach: number;
  qbar: number;
  tas: number;
  cl: number;
  cd: number;
}

/** Flap setting at a fractional detent position (0 = first entry), interpolated between detents. */
export function flapEffect(spec: AircraftSpec, pos: number): FlapSetting {
  const flaps = spec.aero.flaps;
  const p = clamp(pos, 0, flaps.length - 1);
  const i = Math.min(Math.floor(p), flaps.length - 2);
  const a = flaps[Math.max(i, 0)]!;
  const b = flaps[Math.min(Math.max(i, 0) + 1, flaps.length - 1)]!;
  const t = flaps.length === 1 ? 0 : p - Math.max(i, 0);
  const mix = (x: number, y: number) => x + (y - x) * t;
  return {
    name: t < 0.5 ? a.name : b.name,
    dCl: mix(a.dCl, b.dCl),
    dCd: mix(a.dCd, b.dCd),
    kInduced: mix(a.kInduced, b.kInduced),
    dCm: mix(a.dCm, b.dCm),
    thrustLoss: mix(a.thrustLoss, b.thrustLoss),
  };
}

/**
 * How much of the flap lift in aircraft.json the wing gets with the engines at this power (0 = idle, 1 = full dry, mean of all engines).
 * Blown flaps are fed with air from the compressors, so the jet carries more with the engines working hard: that is why an approach is
 * flown with some power on, held back by the airbrakes if need be.
 */
export function flapBlow(spec: AircraftSpec, power: number): number {
  const b = spec.aero.flapBlow;
  return b ? b.idle + (b.full - b.idle) * clamp(power, 0, 1) : 1;
}

/**
 * Hoerner/Wieselsberger aerodynamic ground effect below ~1.25 wingspans AGL:
 * suppresses wingtip vortex downwash, cutting induced drag and boosting lift slope near the runway.
 */
export function groundEffectFactors(heightAglM: number | undefined, spanM: number): { liftScale: number; inducedScale: number } {
  if (heightAglM === undefined || spanM <= 0 || heightAglM >= spanM * 1.25) {
    return { liftScale: 1, inducedScale: 1 };
  }
  const hb = clamp(heightAglM / spanM, 0.08, 1.25);
  const h15 = Math.pow(hb, 1.5);
  const phiRaw = (33 * h15) / (1 + 33 * h15);
  const fade = smoothstep(0.85, 1.25, hb);
  const inducedScale = phiRaw + (1 - phiRaw) * fade;
  const liftScale = 1 + 0.35 * (1 - inducedScale);
  return { liftScale, inducedScale };
}

export const rollMachScale = (mach: number): number => 1 - 0.38 * smoothstep(0.92, 2.2, mach);
export const dampMachScale = (mach: number): number => 1 - 0.36 * smoothstep(0.95, 2.2, mach);
export const rudderMachScale = (mach: number): number => 1 - 0.45 * smoothstep(0.95, 2.2, mach);

/**
 * Lift coefficient. Linear in alpha up to the stall, then blended into a flat-plate curve.
 * `alpha` is in radians. The flap increment is added before the stall blend.
 */
export function liftCoefficient(
  spec: AircraftSpec,
  mach: number,
  alpha: number,
  flapPos: number,
  clMaxScale = 1,
  blow = 1,
  groundLiftScale = 1,
): number {
  const a = spec.aero;
  if (a.parts) return partsLift(spec, mach, alpha, clMaxScale) * groundLiftScale + flapEffect(spec, flapPos).dCl * blow;
  const clAlpha = lookup(a.clAlphaPerRad, mach);
  const flap = flapEffect(spec, flapPos);
  // A slim delta gets extra lift from the vortices that roll up over its leading edges; it grows with the square of alpha.
  const vortex = a.vortexLift ? lookup(a.vortexLift, mach) * Math.sin(alpha) * Math.abs(Math.sin(alpha)) * Math.cos(alpha) : 0;
  const attached = (clAlpha * (alpha - a.alphaZeroDeg * DEG) + vortex + flap.dCl * blow) * groundLiftScale;
  const flat = Math.sin(2 * alpha);
  const stallDeg = a.alphaStallDeg * clamp(clMaxScale, 0.5, 1);
  const sigma = 1 / (1 + Math.exp(-(Math.abs(alpha) - stallDeg * DEG) / (a.stallBlendDeg * DEG)));
  return (1 - sigma) * attached + sigma * flat;
}

/** The angle of attack (radians) that gives a wanted lift coefficient, searched between lo and hi. */
export function alphaForLift(spec: AircraftSpec, mach: number, flapPos: number, cl: number, lo: number, hi: number, blow = 1): number {
  if (liftCoefficient(spec, mach, hi, flapPos, 1, blow) <= cl) return hi;
  if (liftCoefficient(spec, mach, lo, flapPos, 1, blow) >= cl) return lo;
  let a = lo;
  let b = hi;
  for (let i = 0; i < 30; i++) {
    const m = 0.5 * (a + b);
    if (liftCoefficient(spec, mach, m, flapPos, 1, blow) < cl) a = m;
    else b = m;
  }
  return 0.5 * (a + b);
}

export function dragCoefficient(
  spec: AircraftSpec,
  mach: number,
  alpha: number,
  cl: number,
  flapPos: number,
  gearPos: number,
  speedBrakePos = 0,
  extraCd0 = 0,
  clMaxScale = 1,
  blow = 1,
  groundInducedScale = 1,
): number {
  const a = spec.aero;
  const flap = flapEffect(spec, flapPos);
  const clFlap = flap.dCl * blow;
  const clWing = cl - clFlap;
  const induced = (lookup(a.inducedK, mach) * clWing * clWing + flap.kInduced * clFlap * clFlap) * groundInducedScale;
  // Hard turns cost more than the cruise figure says, because the leading edge can no longer keep the air attached.
  const hard = a.inducedHard ? a.inducedHard.k * Math.max(0, clWing - a.inducedHard.fromCl) ** 2 * groundInducedScale : 0;
  const clean = a.parts ? partsDrag(spec, mach, alpha) + flap.kInduced * clFlap * clFlap * groundInducedScale : hard + lookup(a.cd0, mach) + induced;
  const attached = clean + extraCd0 + flap.dCd + a.cdGear * gearPos + 0.068 * clamp(speedBrakePos, 0, 1);
  const stallDeg = a.alphaStallDeg * clamp(clMaxScale, 0.5, 1);
  const sigma = 1 / (1 + Math.exp(-(Math.abs(alpha) - stallDeg * DEG) / (a.stallBlendDeg * DEG)));
  const flat = 0.05 + 1.1 * Math.sin(alpha) * Math.sin(alpha);
  return (1 - sigma) * attached + sigma * Math.max(flat, attached);
}

export function computeAero(spec: AircraftSpec, inp: AeroInput): AeroOutput {
  const { vAirBody: v, omegaBody: w, air, flapPos, gearPos, speedBrakePos = 0, surfaces, extraCd0 = 0, clMaxScale = 1, flapBlow: blow = 1 } = inp;
  const g = spec.geometry;
  const a = spec.aero;
  const tas = Math.hypot(v.x, v.y, v.z);
  const mach = tas / air.soundSpeed;
  const qbar = 0.5 * air.density * tas * tas;
  if (tas < 0.5) {
    return { forceBody: { x: 0, y: 0, z: 0 }, momentBody: { x: 0, y: 0, z: 0 }, alpha: 0, beta: 0, mach, qbar, tas, cl: 0, cd: 0 };
  }
  const alpha = Math.atan2(v.z, v.x);
  const beta = Math.asin(clamp(v.y / tas, -1, 1));
  const ca = Math.cos(alpha);
  const sa = Math.sin(alpha);
  const cb = Math.cos(beta);
  const sb = Math.sin(beta);

  const ge = groundEffectFactors(inp.heightAglM, g.spanM);
  const cl = liftCoefficient(spec, mach, alpha, flapPos, clMaxScale, blow, ge.liftScale);
  const cd = dragCoefficient(spec, mach, alpha, cl, flapPos, gearPos, speedBrakePos, extraCd0, clMaxScale, blow, ge.inducedScale);
  const cy = a.cyBetaPerRad * beta + a.cyDeltaRPerRad * surfaces.rudder;
  const qS = qbar * g.wingAreaM2;

  // Wind-axis force components (drag along -x_w, side along y_w, lift along -z_w), turned into body axes.
  const fxw = -cd * qS;
  const fyw = cy * qS;
  const fzw = -cl * qS;
  const xw = { x: ca * cb, y: sb, z: sa * cb };
  const yw = { x: -ca * sb, y: cb, z: -sa * sb };
  const zw = { x: -sa, y: 0, z: ca };
  const forceBody: Vec3 = {
    x: fxw * xw.x + fyw * yw.x + fzw * zw.x,
    y: fxw * xw.y + fyw * yw.y + fzw * zw.y,
    z: fxw * xw.z + fyw * yw.z + fzw * zw.z,
  };

  const vRate = Math.max(tas, 20); // keeps the rate terms sane at very low speed
  const pHat = (w.x * g.spanM) / (2 * vRate);
  const qHat = (w.y * g.meanChordM) / (2 * vRate);
  const rHat = (w.z * g.spanM) / (2 * vRate);
  const flap = flapEffect(spec, flapPos);

  const rScale = rollMachScale(mach);
  const dScale = dampMachScale(mach);
  const rudScale = rudderMachScale(mach);
  const cm0Eff = a.cm0 + (a.cm0Mach ? lookup(a.cm0Mach, mach) : 0);

  const clRoll =
    a.clBetaPerRad * beta +
    a.clP * rScale * pHat +
    a.clR * rHat +
    a.clDeltaAPerRad * rScale * surfaces.aileron +
    a.clDeltaRPerRad * rudScale * surfaces.rudder;
  const cm =
    (a.parts ? partsPitchMoment(spec, mach, alpha, clMaxScale) : cm0Eff + lookup(a.cmAlphaPerRad, mach) * alpha) +
    flap.dCm +
    a.cmQ * dScale * qHat +
    lookup(a.cmDeltaEPerRad, mach) * surfaces.elevator;
  const cn = lookup(a.cnBetaPerRad, mach) * beta + a.cnR * dScale * rHat + a.cnP * pHat + a.cnDeltaRPerRad * rudScale * surfaces.rudder;

  const momentBody: Vec3 = {
    x: qS * g.spanM * clRoll,
    y: qS * g.meanChordM * cm,
    z: qS * g.spanM * cn,
  };
  return { forceBody, momentBody, alpha, beta, mach, qbar, tas, cl, cd };
}
