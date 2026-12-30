import { DEG, clamp, smoothstep } from './vec';

// How the wind changes with height over one place. Five layers, from the ground up:
//   1. The friction layer (300 to 1,500 m deep): slow and turned to the left at the ground, faster and further clockwise higher up. It is
//      deep in windy or showery air, where the air is stirred, and shallow in calm or sheet-cloud weather.
//   2. A low-level jet on top of it: a narrow band of faster wind, strongest over shallow, unstirred air.
//   3. The free air: a steady change towards the wind of the jet stream, which may blow from quite another direction.
//   4. The jet stream, fastest just below the tropopause (`JET_CORE_M`). It follows the boundary between warm and cold air.
//   5. The stratosphere, where it dies away again.
// Pure sums on a few numbers, so it costs next to nothing to ask.

/** Height of the jet stream's fastest wind, metres. */
export const JET_CORE_M = 9200;
/** Speed at a height in the friction layer goes with height to this power. */
const SHEAR_POWER = 0.11;

export interface WindColumn {
  /** The wind 10 m above the sea, m/s east and north. */
  surfE: number;
  surfN: number;
  /** The wind at `JET_CORE_M`. */
  upE: number;
  upN: number;
  /** Degrees the wind has turned clockwise by the top of the friction layer. */
  veerDeg: number;
  /** How heaped (stirred, 1) or layered (0) the air is. */
  puff: number;
}

/** Depth of the friction layer, metres. */
export function frictionDepthM(speedMs: number, puff: number): number {
  return 300 + 1200 * clamp(0.45 * puff + speedMs / 32, 0, 1);
}

/** The steady wind of a column at a height above the sea. */
export function columnWindAt(c: WindColumn, zMsl: number): { east: number; north: number } {
  const z = Math.max(zMsl, 10);
  const speed = Math.hypot(c.surfE, c.surfN);
  const depth = frictionDepthM(speed, c.puff);
  let gain = Math.pow(Math.min(z, depth) / 10, SHEAR_POWER);
  if (z < depth + 700) {
    const off = (z - depth) / 300;
    gain *= 1 + 0.3 * (1 - 0.7 * c.puff) * smoothstep(2, 9, speed) * Math.exp(-off * off);
  }
  const turn = c.veerDeg * smoothstep(10, depth, z) * DEG;
  const cos = Math.cos(turn) * gain;
  const sin = Math.sin(turn) * gain;
  let east = c.surfE * cos + c.surfN * sin;
  let north = c.surfN * cos - c.surfE * sin;
  if (z > depth) {
    // The change with height is strongest in the upper half, just under the jet.
    const x = Math.min((z - depth) / (JET_CORE_M - depth), 1);
    const t = 0.55 * x + 0.45 * x * x * x;
    const fade = 1 - 0.55 * smoothstep(JET_CORE_M + 600, 16_000, z);
    east = (east + (c.upE - east) * t) * fade;
    north = (north + (c.upN - north) * t) * fade;
  }
  return { east, north };
}

/** Temperature differences are measured over this distance each way, metres: the jet stream does not follow small wrinkles in a front. */
export const THERMAL_REACH_M = 120_000;
/** Height over which the temperature difference at the ground is felt, metres. */
const THERMAL_DEPTH_M = 6500;

/**
 * The jet-stream wind that goes with a surface wind and the way the temperature changes across the map (Celsius a metre, eastward and
 * northward): the thermal wind, which blows with the cold air on its left.
 */
export function jetStreamWind(surfE: number, surfN: number, dTdE: number, dTdN: number): { east: number; north: number } {
  const k = (9.81 / (1.31e-4 * 260)) * THERMAL_DEPTH_M;
  // The pressure pattern itself, without friction, fades somewhat with height.
  const cos = Math.cos(18 * DEG) * 1.05;
  const sin = Math.sin(18 * DEG) * 1.05;
  const east = surfE * cos + surfN * sin - k * dTdN;
  const north = surfN * cos - surfE * sin + k * dTdE;
  const speed = Math.hypot(east, north);
  const cap = speed > 75 ? 75 / speed : 1;
  return { east: east * cap, north: north * cap };
}
