import { atmosphere } from './atmosphere';
import { clamp, lerp, smoothstep } from './vec';
import { NO_TRAIL, type TrailOutlook } from './contrails';
import type { VisualSpec } from './aircraft';

// The dark smoke of older jet engines: soot from the burners. Drawn with the condensation trails (contrails.ts), only for the eye: no pilot of the
// game looks for it.
//
// Smoke is worst at full dry power. Reheat burns most of the soot, which is why pilots of smoky jets went into minimum reheat before a fight.
// Little of it is stopped by looking across the trail and a lot by looking along it, so a smoky jet is easiest to see coming straight at you.

/** Grams of soot per kilogram of fuel at full dry power, and the share of it left in full reheat. */
export interface Soot { gPerKg: number; reheatShare: number }

/** What an aircraft's file says of its smoke; null for clean engines. */
export function sootOf(visual: VisualSpec | undefined): Soot | null {
  const s = visual?.engineSmoke ?? (visual?.smokyExhaust ? { gPerKg: 2.5 } : null);
  return s && s.gPerKg > 0 ? { gPerKg: s.gPerKg, reheatShare: s.reheatShare ?? 0.35 } : null;
}

/** Fuel per newton of dry thrust, kg/s. */
const FUEL_PER_N = 2.2e-5;
/** Light stopped by a gram of soot, m2. Measured soot stops about 8; more here, so that the smoke shows in the game's picture as it does in films. */
const STOPS_M2_PER_G = 20;
/** By then it has thinned out beyond seeing, s. */
const SMOKE_LIFE_S = 45;

/** What the engines leave behind. `strength` is the light stopped per metre of trail (m2/m); the trail's width then says how dark it looks. */
export function smokeOutlook(soot: Soot, dryThrustN: number, power: number, reheat: number, altitudeM: number, speedMs: number): TrailOutlook {
  // Thin air: less fuel.
  const fuelKgS = dryThrustN * FUEL_PER_N * clamp(power, 0, 1) * Math.pow(atmosphere(altitudeM).sigma, 1);
  const grams = fuelKgS * soot.gPerKg * smoothstep(0.35, 0.95, power) * lerp(1, soot.reheatShare, smoothstep(0, 0.3, reheat));
  const strength = (grams * STOPS_M2_PER_G) / Math.max(speedMs, 60);
  return strength < 0.004 ? NO_TRAIL : { strength, lifeS: SMOKE_LIFE_S, spreadMs: 0.15 };
}
