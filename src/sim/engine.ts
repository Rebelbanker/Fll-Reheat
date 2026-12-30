import type { AircraftSpec } from './aircraft';
import { atmosphere, type AirState } from './atmosphere';
import { G0, clamp } from './vec';
import { lookup } from './tables';
import { dragCoefficient, flapEffect } from './aero';
import { storeDragFactor } from './weapons';

// An afterburning turbojet / low-bypass turbofan propulsion model with Brayton-cycle
// thermodynamic TSFC scaling, part-throttle efficiency hook, additive incremental afterburner
// fuel flow, and pressure-scaled idle floor. All per-aircraft parameters live in aircraft.json.

export interface EngineState {
  /** Spool speed, 0 to 1. Idle sits at N_IDLE. */
  n: number;
  /** Reheat (afterburner) level, 0 to 1. */
  reheat: number;
  thrustN: number;
  fuelFlowKgS: number;
}

export const N_IDLE = 0.3;
/** Reheat only lights above this spool speed. */
const N_REHEAT_MIN = 0.95;

/** Parasite drag area (m2) of one unpowered/windmilling jet engine, scaled by engine size and transonic spillage. */
export function windmillingDragAreaM2(spec: AircraftSpec, mach = 0): number {
  const base = clamp((spec.propulsion.dryThrustSeaLevelN / 87_230) * 0.28, 0.06, 0.45);
  const spill = 1 + 0.45 * clamp((mach - 0.85) / 0.4, 0, 1);
  return base * spill;
}

export const newEngine = (): EngineState => ({ n: N_IDLE, reheat: 0, thrustN: 0, fuelFlowKgS: 0 });

/**
 * Effective idle spool floor from optional altitude flameout scheduling (`idleNByAltM`)
 * and high-Mach coast-down RPM interlocks (`highMachIdle`).
 */
export function idleSpoolFloor(spec: AircraftSpec, altM = 0, mach = 0): number {
  let floor = N_IDLE;
  const p = spec.propulsion;
  if (p.idleNByAltM && p.idleNByAltM.length > 0) {
    floor = Math.max(floor, clamp(lookup(p.idleNByAltM, altM), N_IDLE, 0.9));
  }
  if (p.highMachIdle && mach > p.highMachIdle.mach) {
    const blend = clamp((mach - p.highMachIdle.mach) / 0.15, 0, 1);
    floor = Math.max(floor, N_IDLE + (clamp(p.highMachIdle.minN, N_IDLE, 0.9) - N_IDLE) * blend);
  }
  return floor;
}

/** The throttle lever (0..1) as dry power (0..1) and a reheat demand (0..1). */
export function leverToDemand(spec: AircraftSpec, lever: number): { dry: number; reheat: number } {
  const p = spec.propulsion;
  const l = clamp(lever, 0, 1);
  return {
    dry: clamp(l / p.militaryDetent, 0, 1),
    reheat: clamp((l - p.reheatDetent) / (1 - p.reheatDetent), 0, 1),
  };
}

export function stepEngine(spec: AircraftSpec, e: EngineState, lever: number, hasFuel: boolean, dt: number, altM = 0, mach = 0): void {
  const p = spec.propulsion;
  const demand = leverToDemand(spec, hasFuel ? lever : 0);
  const nIdle = idleSpoolFloor(spec, altM, mach);
  const nTarget = hasFuel ? nIdle + (1 - nIdle) * demand.dry : 0;
  const tau = nTarget > e.n ? p.spoolUpS : p.spoolDownS;
  e.n += ((nTarget - e.n) * dt) / tau;
  e.n = clamp(e.n, 0, 1);
  const reheatTarget = hasFuel && e.n >= N_REHEAT_MIN ? demand.reheat : 0;
  const tauR = reheatTarget > e.reheat ? p.reheatLightS : 0.5;
  e.reheat += ((reheatTarget - e.reheat) * dt) / tauR;
  e.reheat = clamp(e.reheat, 0, 1);
}

/** Sea-level standard temperature, K: theta (the inlet temperature ratio) is measured against it. */
const T_STD_K = 288.15;

/** What the intake hands the compressor: total pressure and total temperature at the engine face. */
export interface IntakeState {
  /** Total-pressure recovery of the intake (1 = no loss). */
  recovery: number;
  /** Total pressure at the engine face over sea-level standard pressure. */
  deltaT2: number;
  /** Total temperature at the engine face over 288.15 K. */
  thetaT2: number;
  /** Total temperature at the engine face, K. */
  totalTempK: number;
}

/**
 * The air at the engine face. Flying at Mach M the intake turns the speed into pressure and heat:
 * total pressure = static x (1 + 0.2 M^2)^3.5 x recovery, total temperature = static x (1 + 0.2 M^2).
 * At Mach 2 the ideal pressure rise is 7.8 to 1 (Concorde's real intake reached 7.3 to 1), which is why thrust at high speed
 * and height depends so much on the intake, and why the engine is "temperature limited": the ram heat cannot be refused.
 */
export function intakeState(spec: AircraftSpec, air: AirState, mach: number): IntakeState {
  const recovery = lookup(spec.propulsion.intakeRecovery, mach);
  const m2 = 0.2 * mach * mach;
  const totalTempK = air.temperature * (1 + m2);
  return {
    recovery,
    deltaT2: air.delta * Math.pow(1 + m2, 3.5) * recovery,
    thetaT2: totalTempK / T_STD_K,
    totalTempK,
  };
}

/** Height in the standard atmosphere, metres, for a static pressure ratio. */
export const pressureAltitudeM = (delta: number): number =>
  delta > 0.22336 ? 44_330.8 * (1 - Math.pow(delta, 0.190263)) : 11_000 - 6_341.6 * Math.log(Math.max(delta, 1e-4) / 0.22336);

/**
 * Fills in thrust and fuel flow for the current spool state. Call after stepEngine.
 *
 * Net thrust = sea-level static thrust x (total pressure ratio at the engine face) x (thrust per unit pressure, a table against Mach)
 *              x (a lapse with compressor-inlet temperature) x (a limiter that backs the engine off when the inlet is too hot).
 * `heat` is the kinetic-heating level from thermal.ts (0 cold, 1 budget used up); at 1 the limiter's temperature window drops.
 */
export function computeEngineOutput(spec: AircraftSpec, e: EngineState, air: AirState, mach: number, flapPos: number, heat = 0): void {
  const p = spec.propulsion;
  const ik = intakeState(spec, air, mach);
  const lapse = clamp(Math.pow(ik.thetaT2, -p.inletTempExponent), 0, p.inletTempLapseMax);
  const drop = p.heatSoak.limiterDropK * clamp((heat - 0.9) / 0.1, 0, 1);
  const limiter = clamp((p.inletTempFadeEndK - drop - ik.totalTempK) / (p.inletTempFadeEndK - p.inletTempFadeStartK), p.inletTempFadeFloor, 1);
  const effDeltaT2 = p.maxDeltaT2 !== undefined ? Math.min(ik.deltaT2, p.maxDeltaT2) : ik.deltaT2;
  const base = effDeltaT2 * lapse * limiter;
  const t = p.sf2Thrust;
  const thin = t ? lookup(t.altitudeM, pressureAltitudeM(air.delta)) * limiter : 0;
  const dryMax = p.dryThrustSeaLevelN * (t ? thin * lookup(t.dryMach, mach) : base * lookup(p.thrustPerPtDry, mach));
  const reheatMax = p.reheatThrustSeaLevelN * (t ? thin * lookup(t.wetMach, mach) : base * lookup(p.thrustPerPtReheat, mach));
  const spool = clamp((e.n - N_IDLE) / (1 - N_IDLE), 0, 1);
  const fraction = p.idleThrustFraction + (1 - p.idleThrustFraction) * Math.pow(spool, 1.5);
  const bleed = 1 - flapEffect(spec, flapPos).thrustLoss;
  const dryPart = dryMax * (e.n > 0 ? fraction : 0);
  const reheatPart = Math.max(reheatMax - dryMax, 0) * e.reheat;
  e.thrustN = (dryPart + reheatPart) * bleed;

  // Brayton-cycle TSFC: ambient temperature sqrt(theta) reduction in cold air,
  // part-throttle efficiency hook at low dry power, and additive afterburner fuel flow.
  // Computed on un-bled core thrust so flap-bleed drag doesn't confer a phantom fuel discount.
  const sqrtTheta = Math.sqrt(Math.max(0.5, air.temperature / T_STD_K));
  let partThrottle: number;
  if (p.sfcMinDry !== undefined && p.sfcMinDry < p.sfcDry) {
    const minRatio = clamp(p.sfcMinDry / p.sfcDry, 0.5, 1);
    const optFrac = 0.72;
    if (fraction >= optFrac) {
      const u = (fraction - optFrac) / (1 - optFrac);
      partThrottle = minRatio + (1 - minRatio) * u * u;
    } else {
      const d = optFrac - fraction;
      partThrottle = minRatio + 1.05 * d * d;
    }
  } else {
    partThrottle = 1 + 0.85 * Math.pow(Math.max(0, 0.8 - fraction), 2);
  }
  const dryFlow = dryPart * p.sfcDry * sqrtTheta * lookup(p.sfcMachFactor, mach) * partThrottle;

  let abFlow = 0;
  if (e.reheat > 0 && p.reheatThrustSeaLevelN > p.dryThrustSeaLevelN) {
    const dTsl = p.reheatThrustSeaLevelN - p.dryThrustSeaLevelN;
    const sfcAbIncSl = (p.reheatThrustSeaLevelN * p.sfcReheat - p.dryThrustSeaLevelN * p.sfcDry) / dTsl;
    const abPartial = 1 + 0.15 * (1 - e.reheat);
    const abMach = 1 + 0.06 * mach;
    abFlow = reheatPart * sfcAbIncSl * sqrtTheta * abPartial * abMach;
  }

  const idleSl = Math.max(0.08, p.dryThrustSeaLevelN * p.sfcDry * p.idleThrustFraction * 2.0);
  const idleFloor = idleSl * Math.max(0.25, Math.pow(Math.max(air.delta, 0.05), 0.7));
  e.fuelFlowKgS = e.n >= N_IDLE * 0.9 ? Math.max(dryFlow + abFlow, e.n > 0 ? idleFloor : 0) : 0;
}

export interface CruiseBurnPoint {
  altM: number;
  mach: number;
  tasMs: number;
  fuelFlowKgS: number;
  kgPerM: number;
  reheat: number;
}

/**
 * Solve steady level-flight thrust and fuel flow at a given altitude, Mach, mass, and external store drag area.
 * Returns null if the aircraft cannot sustain level flight at this point (insufficient thrust or CL > 0.78).
 */
export function solveTrimmedBurnAt(
  spec: AircraftSpec,
  altM: number,
  mach: number,
  massKg: number,
  storesDragM2 = 0,
): CruiseBurnPoint | null {
  const air = atmosphere(altM);
  const tasMs = mach * air.soundSpeed;
  if (tasMs < 10) return null;
  const qbar = 0.5 * air.density * tasMs * tasMs;
  const sWing = Math.max(8, spec.geometry.wingAreaM2);
  const cl = (Math.max(1000, massKg) * G0) / Math.max(1, qbar * sWing);
  if (cl > 0.78) return null;

  const cdAirframe = dragCoefficient(spec, mach, 0.04, cl, 0, 0, 0);
  const dragN = qbar * (cdAirframe * sWing + Math.max(0, storesDragM2) * storeDragFactor(mach));
  const ec = spec.propulsion.engineCount;

  const eng = newEngine();
  eng.n = 1;
  eng.reheat = 0;
  computeEngineOutput(spec, eng, air, mach, 0, 0);
  const maxDryN = eng.thrustN * ec;

  if (dragN <= maxDryN) {
    let lo = idleSpoolFloor(spec, altM, mach);
    let hi = 1;
    for (let i = 0; i < 24; i++) {
      const mid = 0.5 * (lo + hi);
      eng.n = mid;
      eng.reheat = 0;
      computeEngineOutput(spec, eng, air, mach, 0, 0);
      if (eng.thrustN * ec < dragN) lo = mid;
      else hi = mid;
    }
    eng.n = 0.5 * (lo + hi);
    eng.reheat = 0;
    computeEngineOutput(spec, eng, air, mach, 0, 0);
    const fuelFlowKgS = eng.fuelFlowKgS * ec;
    return { altM, mach, tasMs, fuelFlowKgS, kgPerM: fuelFlowKgS / tasMs, reheat: 0 };
  }

  eng.n = 1;
  eng.reheat = 1;
  computeEngineOutput(spec, eng, air, mach, 0, 0);
  const maxWetN = eng.thrustN * ec;
  if (dragN > maxWetN) return null;

  const rh = clamp((dragN - maxDryN) / Math.max(1, maxWetN - maxDryN), 0, 1);
  eng.n = 1;
  eng.reheat = rh;
  computeEngineOutput(spec, eng, air, mach, 0, 0);
  const fuelFlowKgS = eng.fuelFlowKgS * ec;
  return { altM, mach, tasMs, fuelFlowKgS, kgPerM: fuelFlowKgS / tasMs, reheat: rh };
}

/**
 * Find the representative trimmed cruise burn point from the live flight model's aerodynamics and propulsion.
 * - `'high'`: lowest kg/m dry cruise across 7.5–11 km (or 3–6 km for subsonic/prop types).
 * - `'low'`: fastest sustainable dry tactical low-level transit at 150 m AGL (falls back to lowest kg/m if wet).
 */
export function estimateOptimalCruiseBurn(
  spec: AircraftSpec,
  massKg: number,
  storesDragM2 = 0,
  mode: 'high' | 'low' = 'high',
): CruiseBurnPoint {
  const maxM = Math.max(0.25, spec.limits.machMax);
  const isSlow = maxM < 0.7;

  if (mode === 'low') {
    const rawMachs = isSlow ? [0.55, 0.48, 0.40, 0.32] : [0.82, 0.78, 0.74, 0.68, 0.62];
    const machs = rawMachs.map((m) => Math.min(m, maxM * 0.85));
    let bestAny: CruiseBurnPoint | null = null;
    for (const m of machs) {
      const pt = solveTrimmedBurnAt(spec, 150, m, massKg, storesDragM2);
      if (!pt) continue;
      if (pt.reheat === 0) return pt;
      if (!bestAny || pt.kgPerM < bestAny.kgPerM) bestAny = pt;
    }
    if (bestAny) return bestAny;
  } else {
    const alts = isSlow ? [3_000, 6_000] : [7_500, 9_500, 11_000];
    const rawMachs = isSlow ? [0.35, 0.45, 0.55, 0.65] : [0.68, 0.74, 0.80, 0.85, 0.88];
    const machs = rawMachs.map((m) => Math.min(m, maxM * (isSlow ? 0.85 : 0.92)));
    let bestDry: CruiseBurnPoint | null = null;
    let bestAny: CruiseBurnPoint | null = null;
    for (const altM of alts) {
      for (const m of machs) {
        const pt = solveTrimmedBurnAt(spec, altM, m, massKg, storesDragM2);
        if (!pt) continue;
        if (pt.reheat === 0 && (!bestDry || pt.kgPerM < bestDry.kgPerM)) bestDry = pt;
        if (!bestAny || pt.kgPerM < bestAny.kgPerM) bestAny = pt;
      }
    }
    if (bestDry) return bestDry;
    if (bestAny) return bestAny;
  }

  // Fallback for extreme out-of-envelope overload/drag combinations
  const tasMs = mode === 'low' ? 240 : 250;
  const fuelFlowKgS = Math.max(0.2, ((Math.max(1000, massKg) * G0) / 6.5) * spec.propulsion.sfcDry);
  return { altM: mode === 'low' ? 150 : 7_500, mach: 0.72, tasMs, fuelFlowKgS, kgPerM: fuelFlowKgS / tasMs, reheat: 0 };
}
