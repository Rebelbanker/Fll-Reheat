import { clamp, dot, length, sub, type Vec3 } from '../vec';
import type { AircraftSpec } from '../aircraft';
import type { CarriedStore } from '../weapons';

// How an aircraft's radar jammer weakens a radar that looks at it (pure sim).
// The jammer's aerials point ahead and behind, as on the F-111's built-in set and the Sky Shadow pod: full strength inside a 60 degree cone
// either way, half of it (in dB) straight out to the side. It works on missile, gun and fighter radars. Long-range search radars use lower
// frequencies than it covers. No real jamming strengths are public, so every strength here is an estimate.

/** Cosine of the half-angle of the cones ahead and behind that get full strength. */
const FULL_CONE_COS = 0.5;
/** Share of the strength (dB) left straight out to the side. */
const SIDE_SHARE = 0.5;

/** Two jammers together: their powers add, so two equal ones give 3 dB more than one. */
export function addJammersDb(a: number, b: number): number {
  if (a <= 0) return Math.max(0, b);
  if (b <= 0) return a;
  return 10 * Math.log10(10 ** (a / 10) + 10 ** (b / 10));
}

/** All the jamming power an aircraft has aboard, dB: its built-in jammer and the strongest pod it carries. 0 if it has neither. */
export function jammerAboardDb(spec: AircraftSpec | undefined, stores: ReadonlyArray<CarriedStore>): number {
  const pod = stores.reduce((best, s) => Math.max(best, s.weapon.pod?.ecmDb ?? 0), 0);
  return addJammersDb(spec?.avionics?.jammerDb ?? 0, pod);
}

/**
 * How much a radar loses (dB) to a jammer that is switched on.
 * `jamFactor`: how badly this radar suffers. 1 = the full strength, 0 = not at all.
 */
export function jammingLossDb(ecmDb: number | undefined, jammerPos: Vec3, jammerVel: Vec3, radarPos: Vec3, jamFactor = 1): number {
  if (!ecmDb || ecmDb <= 0 || jamFactor <= 0) return 0;
  const to = sub(radarPos, jammerPos);
  const span = length(to) * length(jammerVel);
  const alongNose = span > 1e-6 ? Math.abs(dot(to, jammerVel)) / span : 1;
  const share = SIDE_SHARE + (1 - SIDE_SHARE) * clamp(alongNose / FULL_CONE_COS, 0, 1);
  return ecmDb * jamFactor * share;
}
