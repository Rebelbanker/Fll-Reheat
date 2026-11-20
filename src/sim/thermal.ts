// Kinetic heating: how long the airframe, fuel and engines can stay at supersonic speed.
//
// The air that piles up on the nose and in the intakes is hotter than the air around it: total temperature
// Tt = T x (1 + 0.2 M^2). In the stratosphere T is 216.65 K at every height, so Tt depends only on Mach (and on how hot the day is),
// never on altitude. Above a threshold the structure, the fuel (the heat sink for the avionics and hydraulics) and the engines
// soak up heat. The Olympus 22R and the airframe were designed to stand 45 minutes at Mach 2.2.
//
// Model: one number, `heat`, that fills while Tt is above `soakStartK` and drains when it is below. It fills at 1/budget
// per second at the reference temperature (Mach 2.2 on a standard day) and faster as it gets hotter. At 1.0 the engine limiter
// lowers the compressor-inlet temperature it will accept, so the jet slows down until it has cooled.

export interface HeatSoakSpec {
  /** Total temperature (K) above which heat builds up. */
  soakStartK: number;
  /** Total temperature (K) at which the budget below is measured (Mach 2.2 on a standard day is 426 K). */
  refTempK: number;
  /** Minutes at `refTempK` that fill the budget from cold. */
  budgetMinutes: number;
  /** How much faster it fills when hotter than the reference: rate = ((Tt - start) / (ref - start)) ^ exponent. */
  heatExponent: number;
  /** Seconds for the stored heat to fall by a factor e while Tt is below `soakStartK`. */
  coolTimeConstantS: number;
  /** How far (K) the engine limiter lowers its inlet-temperature window when the budget is used up. */
  limiterDropK: number;
}

/** Total (stagnation) temperature of the air at this Mach, K. */
export const totalTempK = (staticTempK: number, mach: number): number => staticTempK * (1 + 0.2 * mach * mach);

/** Rate heat fills, per second, at this total temperature (0 below the threshold). */
export function heatFillRate(spec: HeatSoakSpec, tt: number): number {
  if (tt <= spec.soakStartK) return 0;
  const x = (tt - spec.soakStartK) / (spec.refTempK - spec.soakStartK);
  return Math.pow(x, spec.heatExponent) / (spec.budgetMinutes * 60);
}

/** One step. Returns the new heat level, 0 (cold) to 1.2 (a little past the limit, so recovery takes a moment). */
export function stepHeatSoak(heat: number, spec: HeatSoakSpec, tt: number, dt: number): number {
  const fill = heatFillRate(spec, tt);
  const next = fill > 0 ? heat + fill * dt : heat * Math.exp(-dt / spec.coolTimeConstantS);
  return Math.min(Math.max(next, 0), 1.2);
}

/** Minutes until the limit at the present temperature, or null if the airframe is not heating. */
export function heatMinutesLeft(heat: number, spec: HeatSoakSpec, tt: number): number | null {
  const fill = heatFillRate(spec, tt);
  if (fill <= 0) return null;
  return Math.max(0, (1 - heat) / fill / 60);
}
