// The airframe's speed limit and what happens when a pilot goes past it.
//
// The limit is an INDICATED airspeed (calibrated, what the airspeed indicator reads), the same number at every height. Indicated airspeed
// follows the impact pressure on the nose, so it follows the loads on the structure: 800 kt indicated is Mach 1.21 at sea level,
// Mach 1.67 at 6,000 m and Mach 2.32 at 11,000 m. Above that height the dash Mach (skin temperature, see thermal.ts) is the limit instead.
//
// It is a placard limit, not a wall. A pilot can fly through it in an emergency; the airframe pays for it. Past the limit the airframe
// uses up "overstress", which never heals, at a rate that grows with the square of the excess speed. At `excessFrac` over the limit it
// takes `failTimeS` seconds to break up; at half that excess it takes four times as long.
//
// With the stability assist ON the flight control system also holds the throttle back so the limit is not reached (throttleCeiling).
// With assist OFF ("realistic") nothing stops the pilot and the break-up above applies.

import type { AircraftSpec } from './aircraft';
import type { SimState } from './sim';

const KT_MS = 0.514444;

export interface OverstressSpec {
  /** Fraction over the limit (0.10 = 880 kt for an 800 kt limit) at which the airframe breaks up in `failTimeS`. */
  excessFrac: number;
  /** Seconds to break up when held at `excessFrac` over the limit. */
  failTimeS: number;
}

/** How far over the indicated-airspeed limit this speed is, as a fraction of the limit (0 at or under it). */
export function overspeedExcess(casMs: number, vmoKias: number): number {
  return Math.max(0, casMs / KT_MS / vmoKias - 1);
}

/** Overstress added per second at this calibrated airspeed (m/s). Zero at or below the limit. */
export function overstressRate(casMs: number, vmoKias: number, o: OverstressSpec): number {
  const x = overspeedExcess(casMs, vmoKias) / o.excessFrac;
  return (x * x) / o.failTimeS;
}

/** Advance the airframe's accumulated overstress: 0 sound, 1 broken up. Never decreases. */
export function stepOverstress(overstress: number, casMs: number, vmoKias: number, o: OverstressSpec, dt: number): number {
  return overstress + overstressRate(casMs, vmoKias, o) * dt;
}

/** Seconds until the airframe breaks up if it were held at this speed from now, or null when it is not over the limit. */
export function secondsToBreakup(overstress: number, casMs: number, vmoKias: number, o: OverstressSpec): number | null {
  const r = overstressRate(casMs, vmoKias, o);
  return r > 0 ? Math.max(0, 1 - overstress) / r : null;
}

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
