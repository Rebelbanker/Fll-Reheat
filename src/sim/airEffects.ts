// When the air makes the aircraft's passage visible: vapour from the wingtips, the cloud of a shock wave, and the
// smoke of the tyres (trails high up: contrails.ts). These are rules of thumb that give the right picture in the right conditions, not a physical model of condensation:
// each answers "how much, 0 to 1" from the flight conditions, so the renderer only has to draw what it is told. Pure maths, tested on its own.

import type { SurfaceKind } from './world';

const clamp = (x: number, lo: number, hi: number): number => Math.min(Math.max(x, lo), hi);
const smoothstep = (a: number, b: number, x: number): number => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/**
 * Condensation in the wingtip vortices: seen when the wings are loaded hard (a tight turn or pull-up) in damp air, and not high up where the
 * air is too thin to make a strong vortex or too cold for water to condense (the contrail takes over).
 */
export function vortexStrength(nz: number, altitudeM: number, humidity: number): number {
  const load = smoothstep(1.9, 4.2, nz);
  const damp = smoothstep(0.3, 0.7, humidity);
  const low = 1 - smoothstep(5500, 9000, altitudeM);
  return clamp(load * damp * low, 0, 1);
}

/**
 * The cloud round the rear of the aircraft at the speed of sound: the air's pressure drops as it goes past, the drop cools it, and in damp air the
 * water condenses. Seen only near Mach 1 (a little below to a little above it), low down in damp air.
 */
export function condensationCone(mach: number, altitudeM: number, humidity: number): number {
  const transonic = smoothstep(0.86, 0.96, mach) * (1 - smoothstep(1.02, 1.22, mach));
  const damp = smoothstep(0.35, 0.8, humidity);
  const low = 1 - smoothstep(3500, 7500, altitudeM);
  return clamp(transonic * damp * low, 0, 1);
}

/**
 * How much smoke the wheels throw up at touchdown. The tyres are stopped and the runway is going by: the faster the aircraft is going, the more
 * rubber is scrubbed off in spinning them up, and a harder arrival (a bigger sink rate) scrubs more. Slow rolling gives none. Wet runways give less.
 */
export function tyreSmokeAmount(groundSpeedMs: number, sinkMs: number, wet = 0): number {
  const speed = smoothstep(28, 85, groundSpeedMs);
  const hard = 0.55 + 0.45 * smoothstep(0.2, 2.2, sinkMs);
  return clamp(speed * hard * (1 - 0.7 * clamp(wet, 0, 1)), 0, 1);
}

/** How fast a tyre turns (as the speed of its tread, m/s): the runway brings a stopped one up to speed in about half a second, and in the air it runs down slowly. */
export const spinUp = (spinMs: number, groundSpeedMs: number, contact: boolean, dt: number): number =>
  contact ? groundSpeedMs + (spinMs - groundSpeedMs) * Math.exp(-dt / 0.28) : spinMs * Math.exp(-dt / 25);

/** What a wheel throws into the air. Smoke comes from the tyre itself, the rest from what lies on the ground. */
export type ThrownUp = 'smoke' | 'spray' | 'slush' | 'snow' | 'dust' | 'mud';

export interface RollingSurface {
  kind: SurfaceKind;
  /** Water, slush or snow lying on it (0..1). */
  wet: number;
  frozen: boolean;
  slushy: boolean;
  heightM: number;
  /** Open ground above this height is under snow. */
  snowlineM: number;
}

/** What a rolling wheel throws up besides smoke, and how much (0..1). Next to nothing at taxi speed; a clean dry runway gives none at any speed. */
export function wheelThrow(speedMs: number, on: RollingSurface): { kind: ThrownUp; amount: number } | null {
  const fast = smoothstep(9, 60, speedMs);
  const lying = smoothstep(0.1, 0.8, on.wet);
  let kind: ThrownUp;
  let amount = fast;
  if (on.kind === 'water') kind = 'spray';
  else if (on.kind === 'asphalt') {
    kind = on.frozen ? 'snow' : on.slushy ? 'slush' : 'spray';
    amount *= lying;
  } else if (on.heightM > on.snowlineM) kind = 'snow';
  else {
    kind = lying > 0.35 ? 'mud' : 'dust';
    amount *= 0.8;
  }
  return amount > 0.03 ? { kind, amount } : null;
}

/**
 * The shimmer of hot air behind an engine: how strong (0..1) from how hard it is working. Reheat roughly doubles the heat, and the shimmer
 * fades as the aircraft speeds up (the hot gas is carried away faster and mixes sooner).
 */
export function heatShimmerStrength(thrustFraction: number, reheat: number, mach: number): number {
  const hot = clamp(0.25 * clamp(thrustFraction, 0, 1) + 0.75 * clamp(reheat, 0, 1), 0, 1);
  return hot * (1 - 0.6 * smoothstep(0.3, 1.1, mach));
}

/** The dampness of the air for these effects (0..1) from the weather: overcast and rain mean damp air. */
export const humidityFromWeather = (overcast: number, rain: number): number => clamp(0.3 + 0.5 * clamp(overcast, 0, 1) + 0.3 * clamp(rain, 0, 1), 0, 1);

/**
 * Relative humidity (0..1, over water) at a height, for vapour worked out from the real pressure round the wing. Moist sea air comes nearer to
 * soaked with height until the cloud base, where it is; between scattered clouds it is a little drier than in them, and above their tops it is dry
 * except near the next layer. `cloud` and `rain` (0..1) are what the aircraft itself is flying through.
 */
export function relativeHumidityAt(z: number, layers: readonly { baseM: number; thicknessM: number; cover: number }[], cloud: number, rain: number): number {
  const low = layers[0];
  const base = clamp(low?.baseM ?? 900, 200, 2000);
  const top = base + Math.max(low?.thicknessM ?? 500, 300);
  const cover = clamp(low?.cover ?? 0, 0, 1);
  const below = 0.96 * Math.exp((-0.05 * Math.max(base - z, 0)) / 125);
  const among = 0.72 + 0.22 * cover;
  let rh = below + (Math.min(among, 0.96) - below) * smoothstep(base, base + 250, z);
  rh += (0.32 - rh) * smoothstep(top - 150, top + 350, z);
  for (const l of layers.slice(1)) {
    const near = smoothstep(l.baseM - 500, l.baseM, z) * (1 - smoothstep(l.baseM + l.thicknessM, l.baseM + l.thicknessM + 300, z));
    rh = Math.max(rh, near * clamp(l.cover, 0, 1) * 0.85);
  }
  rh = Math.max(rh, 0.94 * smoothstep(0.02, 0.4, rain));
  return clamp(rh + (0.99 - rh) * smoothstep(0.02, 0.25, cloud), 0, 1);
}

/** Ground at or below this height (metres) counts as open water for the spray: the sea is at 0, and the simulation treats anything above half a metre as land. */
export const SEA_LEVEL_LIMIT_M = 0.5;
/** Above this height over the water (metres) a jet throws up no spray at all. */
export const SPRAY_MAX_HEIGHT_M = 42;

/**
 * Spray whipped up by a jet low over the sea: its engines blast the water and its wake drags a line of mist along behind it. None above about 40 m,
 * a lot below 10 m; none when slow (a hover would need rotor wash, not this), little at idle and more at full power.
 * `heightM` is the height of the belly over the water, `groundSpeedMs` its speed over it, `thrustFraction` 0..1 of what the engines can give.
 */
export function seaSpray(heightM: number, groundSpeedMs: number, thrustFraction: number): number {
  const low = 1 - smoothstep(6, SPRAY_MAX_HEIGHT_M, heightM);
  const fast = smoothstep(25, 90, groundSpeedMs);
  const power = 0.3 + 0.7 * smoothstep(0.1, 0.9, thrustFraction);
  return clamp(low * low * fast * power * 1.25, 0, 1);
}

/** How rough the sea has to be before the wind tears spray off the crests (m/s of wind): the first whitecaps blow off around Beaufort 6. */
export const SPINDRIFT_FROM_MS = 12;
/** The wind at which the air is full of spray (a storm, Beaufort 10). */
export const SPINDRIFT_FULL_MS = 26;

/** How much of the sea's surface is wreathed in blown spray (0..1) at a wind speed in m/s: nothing in a fresh breeze, streaks in a gale, a white veil in a storm. */
export function spindrift(windMs: number): number {
  return smoothstep(SPINDRIFT_FROM_MS, SPINDRIFT_FULL_MS, windMs);
}
