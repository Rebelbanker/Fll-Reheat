// The airframe's speed limit and what happens when a pilot goes past it.
//
// The limit is an INDICATED airspeed (calibrated, what the airspeed indicator reads), the same number at every height. Indicated airspeed
// follows the impact pressure on the nose, so it follows the loads on the structure: 800 kt indicated is Mach 1.21 at sea level,
// Mach 1.67 at 6,000 m and Mach 2.32 at 11,000 m. Above that height the dash Mach (skin temperature, see thermal.ts) is the limit instead.
//
// It is a placard limit, not a wall. Past it the OVERSPEED warning comes on and nothing breaks: failures in this game come from battle damage only
// (Alex, 2026-12-22; until then the airframe broke up after a while past the limit).
//
// With the stability assist ON the flight control system also holds the throttle back so the limit is not reached (throttleCeiling).
// With assist OFF only drag holds the speed down.

import type { AircraftSpec } from './aircraft';
import type { SimState } from './sim';

const KT_MS = 0.514444;

/**
 * The speed limiter the stability assist adds: the highest throttle lever position (0..1) that keeps the aircraft under its
 * indicated-airspeed limit. It looks `leadS` seconds ahead along the present acceleration, so it eases the throttle back before
 * the limit is reached, and it closes from full throttle to idle over `bandKt` knots. A pilot with the lever at full power settles at the limit minus the band times
 * the lever position that holds the speed, so up to one band under it. Returns 1 (no limit) when `bandKt` is 0.
 * It can only take power away: a dive with the throttle at idle can still go past the limit.
 */
export function throttleCeiling(casMs: number, casRateMs2: number, vmoKias: number, bandKt: number, leadS: number): number {
  if (bandKt <= 0) return 1;
  const predictedKias = (casMs + casRateMs2 * leadS) / KT_MS;
  return Math.min(1, Math.max(0, (vmoKias - predictedKias) / bandKt));
}

/** True when the aircraft is past its indicated-airspeed limit, or past the dash Mach by a margin (the OVERSPEED warning). */
export function overspeedWarning(s: SimState, spec: AircraftSpec): boolean {
  return s.data.cas / KT_MS > spec.limits.vmoKias || s.data.mach > spec.propulsion.machLimiter + 0.03;
}
