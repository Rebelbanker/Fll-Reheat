import type { AircraftSpec } from './aircraft';
import type { AirState } from './atmosphere';
import { clamp } from './vec';
import { lookup } from './tables';
import { flapEffect } from './aero';

// A simple afterburning turbojet model. One shared state shape per engine.
// Thrust = (dry thrust at the current spool speed) + (reheat increment), both scaled for altitude
// (total pressure at the engine face, set by the intake and Mach number) and inlet temperature. All the numbers live in aircraft.json.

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
/** Minimum fuel flow at idle, kg/s per engine. */
const IDLE_FUEL_FLOW = 0.25;

export const newEngine = (): EngineState => ({ n: N_IDLE, reheat: 0, thrustN: 0, fuelFlowKgS: 0 });

/** The throttle lever (0..1) as dry power (0..1) and a reheat demand (0..1). */
export function leverToDemand(spec: AircraftSpec, lever: number): { dry: number; reheat: number } {
  const p = spec.propulsion;
  const l = clamp(lever, 0, 1);
  return {
    dry: clamp(l / p.militaryDetent, 0, 1),
    reheat: clamp((l - p.reheatDetent) / (1 - p.reheatDetent), 0, 1),
  };
}

export function stepEngine(spec: AircraftSpec, e: EngineState, lever: number, hasFuel: boolean, dt: number): void {
  const p = spec.propulsion;
  const demand = leverToDemand(spec, hasFuel ? lever : 0);
  const nTarget = hasFuel ? N_IDLE + (1 - N_IDLE) * demand.dry : 0;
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
  const base = ik.deltaT2 * lapse * limiter;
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
  const sfc = (p.sfcDry + (p.sfcReheat - p.sfcDry) * e.reheat) * lookup(p.sfcMachFactor, mach);
  e.fuelFlowKgS = e.n >= N_IDLE * 0.9 ? Math.max(e.thrustN * sfc, IDLE_FUEL_FLOW * (e.n > 0 ? 1 : 0)) : 0;
}
