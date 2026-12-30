import type { AircraftSpec } from './aircraft';
import { lookup } from './tables';
import { clamp, lerp, smoothstep } from './vec';

/** The most g the flight control system allows with this weight of stores and Mach number: clean limit, easing down with stores if configured. */
export function gLimit(spec: AircraftSpec, storesKg: number, mach = 0): number {
  const { nzMax, nzMaxByMach, nzMaxHeavy, heavyStoresKg } = spec.assist;
  const cleanLimit = nzMaxByMach ? lookup(nzMaxByMach, mach) : nzMax;
  if (nzMaxHeavy === undefined || heavyStoresKg === undefined) return cleanLimit;
  return lerp(cleanLimit, Math.min(cleanLimit, nzMaxHeavy), clamp(storesKg / heavyStoresKg, 0, 1));
}

/** Greying begins above this much held g, and is as deep as it gets at the second figure. */
const GREY_FROM_G = 4.5;
const GREY_FULL_G = 7.5;
/** Seconds to grey out under steady g, and to see clearly again after easing off. */
const GREY_IN_S = 4;
const GREY_OUT_S = 1.2;

/** How grey the pilot's sight has gone, 0 (clear) to 1. High g has to be held to matter: a short hard pull costs nothing. The controls are never taken away. */
export function stepGreyOut(grey: number, nz: number, dt: number): number {
  const target = smoothstep(GREY_FROM_G, GREY_FULL_G, nz);
  return clamp(grey + (target - grey) * (1 - Math.exp(-dt / (target > grey ? GREY_IN_S : GREY_OUT_S))), 0, 1);
}

/**
 * Full physiological G-strain state:
 * - Positive-G greyout/blackout with rapid-onset G-suit lag sensitivity
 * - Negative-G redout (-1.5 G onset to -3.2 G full)
 * - Push-pull effect: negative-G exposure transiently lowers positive-G tolerance by up to 1.8 G
 */
export interface GPhysiologyState {
  greyOut: number;
  redOut: number;
  pushPullPenaltyG: number;
  prevNz: number;
}

export const createGPhysiology = (): GPhysiologyState => ({
  greyOut: 0,
  redOut: 0,
  pushPullPenaltyG: 0,
  prevNz: 1,
});

export function stepGPhysiology(st: GPhysiologyState, nz: number, dt: number): GPhysiologyState {
  const safeDt = clamp(dt, 0, 0.1);
  // Push-pull penalty: negative-G unloading drops subsequent +G tolerance rapidly and recovers slowly (~7 s)
  const ppTarget = smoothstep(-0.5, 2.0, -nz) * 1.8;
  const ppTau = ppTarget > st.pushPullPenaltyG ? 1.2 : 7.0;
  const pushPullPenaltyG = clamp(
    st.pushPullPenaltyG + (ppTarget - st.pushPullPenaltyG) * (1 - Math.exp(-safeDt / ppTau)),
    0,
    1.8,
  );

  // Positive-G greyout/blackout (rapid onset outpaces anti-G suit inflation)
  const posOnset = safeDt > 1e-4 ? Math.max(0, (nz - st.prevNz) / safeDt) : 0;
  const posBoost = 1 + 0.8 * smoothstep(2.5, 9.0, posOnset);
  const effFromG = Math.max(2.6, GREY_FROM_G - pushPullPenaltyG);
  const effFullG = Math.max(5.2, GREY_FULL_G - pushPullPenaltyG);
  const greyTarget = smoothstep(effFromG, effFullG, nz);
  const greyTau = greyTarget > st.greyOut ? GREY_IN_S / posBoost : GREY_OUT_S;
  const greyOut = clamp(st.greyOut + (greyTarget - st.greyOut) * (1 - Math.exp(-safeDt / greyTau)), 0, 1);

  // Negative-G redout (-1.5 G onset .. -3.2 G full)
  const negOnset = safeDt > 1e-4 ? Math.max(0, (st.prevNz - nz) / safeDt) : 0;
  const negBoost = 1 + 0.5 * smoothstep(2.0, 7.0, negOnset);
  const redTarget = smoothstep(1.5, 3.2, -nz);
  const redTau = redTarget > st.redOut ? 2.4 / negBoost : 1.8;
  const redOut = clamp(st.redOut + (redTarget - st.redOut) * (1 - Math.exp(-safeDt / redTau)), 0, 1);

  return { greyOut, redOut, pushPullPenaltyG, prevNz: nz };
}
