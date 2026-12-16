import type { WeatherSample } from './weather';
import { clamp } from './vec';

// Pure deterministic airframe icing model (scaffolding seam for March 1986 Iceland weather).
// Models supercooled cloud/rain droplet accretion with ram-air kinetic heating and anti-ice bleed.

export type IcingSeverity = 'none' | 'trace' | 'light' | 'moderate' | 'severe';

export interface IcingState {
  iceMassKg: number;
  severity: number;
  accretionRateKgS: number;
  antiIceOn: boolean;
  zone: IcingSeverity;
}

export interface IcingAeroModifier {
  extraMassKg: number;
  extraCd0: number;
  clMaxScale: number;
  thrustLossFrac: number;
}

const MAX_ICE_KG = 120;
const SEVERE_REF_KG = 60;

function icingZoneFor(severity: number): IcingSeverity {
  if (severity <= 0.02) return 'none';
  if (severity < 0.2) return 'trace';
  if (severity < 0.45) return 'light';
  if (severity < 0.75) return 'moderate';
  return 'severe';
}

/** Create a clean initial icing state. */
export function createIcingState(antiIceOn = false): IcingState {
  return {
    iceMassKg: 0,
    severity: 0,
    accretionRateKgS: 0,
    antiIceOn,
    zone: 'none',
  };
}

/** Step deterministic airframe ice accretion/shedding over `dt` seconds. */
export function stepIcing(
  state: IcingState,
  sample: Pick<WeatherSample, 'temperatureC' | 'liquidWaterGPerM3' | 'rainRate'>,
  tasMs: number,
  dt: number,
  antiIceOn = state.antiIceOn,
): IcingState {
  const safeDt = Math.max(0, dt);
  // Kinetic ram temperature rise (~V^2 / 2*cp, cp ≈ 1005 J/(kg·K)): high-speed jets self-deice via skin friction.
  const ramTempC = sample.temperatureC + (tasMs * tasMs) / 2010;
  let accretionRateKgS = 0;

  if (antiIceOn || ramTempC > 1.0) {
    if (state.iceMassKg > 0) {
      const meltBoost = antiIceOn ? 0.65 : 0;
      const warmMelt = ramTempC > 1.0 ? clamp((ramTempC - 1.0) * 0.08, 0, 1.2) : 0;
      accretionRateKgS = -(meltBoost + warmMelt);
    }
  } else if (ramTempC >= -20 && ramTempC <= 0 && sample.liquidWaterGPerM3 > 0.01) {
    // Peak supercooled droplet icing around -8 C, tapering toward 0 C and -20 C.
    const tempWeight = 1 - clamp(Math.abs(ramTempC + 8) / 12, 0, 1);
    const speedFactor = clamp(tasMs / 160, 0.2, 2.0);
    const lwc = clamp(sample.liquidWaterGPerM3 + sample.rainRate * 0.15, 0, 1.6);
    accretionRateKgS = 0.28 * tempWeight * lwc * speedFactor;
  }

  const iceMassKg = clamp(state.iceMassKg + accretionRateKgS * safeDt, 0, MAX_ICE_KG);
  const severity = clamp(iceMassKg / SEVERE_REF_KG, 0, 1);
  return {
    iceMassKg,
    severity,
    accretionRateKgS,
    antiIceOn,
    zone: icingZoneFor(severity),
  };
}

/** Compute aerodynamic mass/drag/stall/thrust modifiers from accumulated airframe ice. */
export function icingAeroModifier(state: IcingState): IcingAeroModifier {
  return {
    extraMassKg: state.iceMassKg,
    extraCd0: state.severity * 0.012,
    clMaxScale: 1 - state.severity * 0.22,
    thrustLossFrac: state.antiIceOn ? 0.02 : state.severity * 0.06,
  };
}
