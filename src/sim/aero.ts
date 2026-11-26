import type { AircraftSpec, FlapSetting } from './aircraft';
import type { AirState } from './atmosphere';
import { DEG, Vec3, clamp } from './vec';
import { lookup } from './tables';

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
 * Lift coefficient. Linear in alpha up to the stall, then blended into a flat-plate curve.
 * `alpha` is in radians. The flap increment is added before the stall blend.
 */
export function liftCoefficient(spec: AircraftSpec, mach: number, alpha: number, flapPos: number): number {
  const a = spec.aero;
  const clAlpha = lookup(a.clAlphaPerRad, mach);
  const flap = flapEffect(spec, flapPos);
  const attached = clAlpha * (alpha - a.alphaZeroDeg * DEG) + flap.dCl;
  const flat = Math.sin(2 * alpha);
  const sigma = 1 / (1 + Math.exp(-(Math.abs(alpha) - a.alphaStallDeg * DEG) / (a.stallBlendDeg * DEG)));
  return (1 - sigma) * attached + sigma * flat;
}

/** The angle of attack (radians) that gives a wanted lift coefficient, searched between lo and hi. */
export function alphaForLift(spec: AircraftSpec, mach: number, flapPos: number, cl: number, lo: number, hi: number): number {
  if (liftCoefficient(spec, mach, hi, flapPos) <= cl) return hi;
  if (liftCoefficient(spec, mach, lo, flapPos) >= cl) return lo;
  let a = lo;
  let b = hi;
  for (let i = 0; i < 30; i++) {
    const m = 0.5 * (a + b);
    if (liftCoefficient(spec, mach, m, flapPos) < cl) a = m;
    else b = m;
  }
  return 0.5 * (a + b);
}

export function dragCoefficient(spec: AircraftSpec, mach: number, alpha: number, cl: number, flapPos: number, gearPos: number, speedBrakePos = 0): number {
  const a = spec.aero;
  const flap = flapEffect(spec, flapPos);
  const clWing = cl - flap.dCl;
  const induced = lookup(a.inducedK, mach) * clWing * clWing + flap.kInduced * flap.dCl * flap.dCl;
  const attached = lookup(a.cd0, mach) + induced + flap.dCd + a.cdGear * gearPos + 0.068 * clamp(speedBrakePos, 0, 1);
  const sigma = 1 / (1 + Math.exp(-(Math.abs(alpha) - a.alphaStallDeg * DEG) / (a.stallBlendDeg * DEG)));
  const flat = 0.05 + 1.1 * Math.sin(alpha) * Math.sin(alpha);
  return (1 - sigma) * attached + sigma * Math.max(flat, attached);
}

export function computeAero(spec: AircraftSpec, inp: AeroInput): AeroOutput {
  const { vAirBody: v, omegaBody: w, air, flapPos, gearPos, speedBrakePos = 0, surfaces } = inp;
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

  const cl = liftCoefficient(spec, mach, alpha, flapPos);
  const cd = dragCoefficient(spec, mach, alpha, cl, flapPos, gearPos, speedBrakePos);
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

  const clRoll =
    a.clBetaPerRad * beta + a.clP * pHat + a.clR * rHat + a.clDeltaAPerRad * surfaces.aileron + a.clDeltaRPerRad * surfaces.rudder;
  const cm =
    a.cm0 +
    lookup(a.cmAlphaPerRad, mach) * alpha +
    flap.dCm +
    a.cmQ * qHat +
    lookup(a.cmDeltaEPerRad, mach) * surfaces.elevator;
  const cn = lookup(a.cnBetaPerRad, mach) * beta + a.cnR * rHat + a.cnP * pHat + a.cnDeltaRPerRad * surfaces.rudder;

  const momentBody: Vec3 = {
    x: qS * g.spanM * clRoll,
    y: qS * g.meanChordM * cm,
    z: qS * g.spanM * cn,
  };
  return { forceBody, momentBody, alpha, beta, mach, qbar, tas, cl, cd };
}
