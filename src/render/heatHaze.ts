import type { PerspectiveCamera, Vector3 } from 'three';

/**
 * The shimmer of hot air behind an engine, as the final picture pass sees it: a slim cone on the screen, from the nozzle backwards, inside which the
 * picture is jiggled a few pixels by drifting noise. This file turns "a nozzle at this world position, gas going this way, this hot" into that
 * screen cone (two end points and two widths, in pixels of the drawing), or into nothing when it could not be seen.
 *
 * The pass has no depth to go on, so anything in front of the hot air shimmers a little too; in practice that is only a wing seen across the
 * exhaust, and from behind (the usual view) the aircraft is correctly seen *through* the shimmer.
 */
export interface HazeSource {
  /** Nozzle, in drawing pixels (origin bottom-left, like gl_FragCoord). */
  x0: number;
  y0: number;
  /** Far end of the cone. */
  x1: number;
  y1: number;
  /** Half-width of the cone at each end, pixels. */
  r0: number;
  r1: number;
  /** Largest sideways shift of the picture, pixels. */
  amp: number;
}

/** The most sources the pass takes (the TSR-2 has two engines; four leaves room for other aircraft). */
export const HAZE_MAX = 4;

/** Half-width of the hot air at the nozzle and at its far end, metres. */
export const HAZE_R0_M = 0.5;
export const HAZE_R1_M = 3.2;
/** Strength below which nothing is drawn, and how far away (metres) the shimmer stops being worth drawing. */
const MIN_STRENGTH = 0.03;
const MAX_RANGE_M = 450;
const NEAR_M = 0.5;
/** Shift of the picture, in metres at the nozzle, for a full-strength shimmer, and the cap in pixels. */
const AMP_M = 0.22;
const AMP_MAX_PX = 9;

/** How far back the hot air reaches (metres): a dry engine only a little, a full reheat a long way. */
export function hazeLengthM(strength: number): number {
  return 10 + 22 * Math.min(Math.max(strength, 0), 1);
}

/**
 * The screen cone for one engine. `dir` is the way the gas flows (world axes, unit length). Returns null when the engine is too cool, too far,
 * or behind the camera. The camera's matrices must be current.
 */
export function hazeSource(camera: PerspectiveCamera, pos: Vector3, dir: Vector3, strength: number, viewW: number, viewH: number, out?: HazeSource): HazeSource | null {
  if (strength < MIN_STRENGTH) return null;
  const inv = camera.matrixWorldInverse.elements;
  const p = camera.projectionMatrix.elements;
  // Camera space: looking down -Z, so a thing's depth is -z.
  const x = inv[0]! * pos.x + inv[4]! * pos.y + inv[8]! * pos.z + inv[12]!;
  const y = inv[1]! * pos.x + inv[5]! * pos.y + inv[9]! * pos.z + inv[13]!;
  const z = inv[2]! * pos.x + inv[6]! * pos.y + inv[10]! * pos.z + inv[14]!;
  const dx = inv[0]! * dir.x + inv[4]! * dir.y + inv[8]! * dir.z;
  const dy = inv[1]! * dir.x + inv[5]! * dir.y + inv[9]! * dir.z;
  const dz = inv[2]! * dir.x + inv[6]! * dir.y + inv[10]! * dir.z;
  const depth0 = -z;
  if (depth0 < NEAR_M || depth0 > MAX_RANGE_M) return null;
  let len = hazeLengthM(strength);
  // Gas flowing towards the camera must stop before it reaches it.
  if (dz > 1e-4 && depth0 - dz * len < NEAR_M) len = (depth0 - NEAR_M) / dz;
  if (len < 1) return null;
  const depth1 = depth0 - dz * len;
  const focal = (p[5]! * viewH) / 2;
  const sx = (p[0]! * viewW) / 2;
  const o = out ?? { x0: 0, y0: 0, x1: 0, y1: 0, r0: 0, r1: 0, amp: 0 };
  o.x0 = viewW / 2 + (sx * x) / depth0;
  o.y0 = viewH / 2 + (focal * y) / depth0;
  o.x1 = viewW / 2 + (sx * (x + dx * len)) / depth1;
  o.y1 = viewH / 2 + (focal * (y + dy * len)) / depth1;
  o.r0 = Math.max((HAZE_R0_M * focal) / depth0, 1.5);
  o.r1 = Math.max((HAZE_R1_M * focal) / depth1, 3);
  o.amp = Math.min(AMP_MAX_PX, (AMP_M * focal) / depth0) * Math.min(strength, 1);
  return o.amp < 0.15 ? null : o;
}
