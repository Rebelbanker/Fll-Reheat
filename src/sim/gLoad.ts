import type { AircraftSpec } from './aircraft';
import { clamp, lerp, smoothstep } from './vec';

/** The most g the flight control system allows with this weight of stores: the clean limit, easing down to the heavy one as stores are added. */
export function gLimit(spec: AircraftSpec, storesKg: number): number {
  const { nzMax, nzMaxHeavy, heavyStoresKg } = spec.assist;
  if (nzMaxHeavy === undefined || heavyStoresKg === undefined) return nzMax;
  return lerp(nzMax, nzMaxHeavy, clamp(storesKg / heavyStoresKg, 0, 1));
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
