import type { PerspectiveCamera } from 'three';
import type { Node } from 'three/webgpu';
import { clamp, float, max, min, viewZToPerspectiveDepth, viewZToReversedPerspectiveDepth } from 'three/tsl';
import type { TslVal } from './tsl/noiseNodes';

// Which way the depth picture counts.
//
// A depth picture stores roughly "near / distance". Counted the usual way (near 0, far 1) everything more than a few hundred metres off is squeezed
// against 1, where a 32-bit number has steps of only 1/17,000,000: 27 m of ground at 30 km. Counted backwards (near 1, far 0) the far end sits against
// 0, where such numbers are very fine, and the step at 30 km is a few millimetres. Same size, same speed (`?revz=0` counts the usual way).
//
// RULE: never compare a stored depth with a number, and never take the min or max of two, except through the helpers here. Turning a depth into a place
// (`getViewPosition`, `perspectiveDepthToViewZ`) needs no care: three.js knows the direction.

const wanted = typeof location === 'undefined' || new URLSearchParams(location.search).get('revz') !== '0';

/** Set once in main.ts, as soon as the renderer exists and before any material is made from these helpers. */
export const depthDir = { reversed: wanted };

/** three.js turns a camera round when it first draws with it, which would undo what temporal anti-aliasing has just done to the matrix. Do it up front. */
export function useDepthDir(camera: PerspectiveCamera): void {
  (camera as unknown as { _reversedDepth: boolean })._reversedDepth = depthDir.reversed;
  camera.updateProjectionMatrix();
}

/** What is drawn at the far end of the world: sky, and the sea sheet. `eps` is the distance from the far end, in usual depth units. */
export const isFarDepth = (d: TslVal, eps = 1e-5): TslVal => (depthDir.reversed ? d.lessThan(eps) : d.greaterThan(1 - eps));
/** Anything closer than that. */
export const isNearerThan = (d: TslVal, eps: number): TslVal => (depthDir.reversed ? d.greaterThan(eps) : d.lessThan(1 - eps));
/** In front of the world: only the cockpit's mask is drawn this close to the eye. */
export const isMaskDepth = (d: TslVal, eps: number): TslVal => (depthDir.reversed ? d.greaterThan(1 - eps) : d.lessThan(eps));
/** The one of two stored depths that is closer to the eye, and the value to start such a search from. */
export const nearerDepth = (a: TslVal, b: TslVal): TslVal => (depthDir.reversed ? max(a, b) : min(a, b));
export const farthestDepth = (): TslVal => float(depthDir.reversed ? 0 : 1);
/** The stored depth as usual (near 0, far 1), for rough comparisons only. */
export const usualDepth = (d: TslVal): TslVal => (depthDir.reversed ? float(1).sub(d) : d);

/** Clip-space z for something drawn `eps` short of the far end. */
export const farClipZ = (w: TslVal, eps: number): TslVal => w.mul(depthDir.reversed ? eps : 1 - eps);
/** Clip-space z kept from falling off the far end. */
export const keepInsideFar = (z: TslVal, w: TslVal, eps: number): TslVal => (depthDir.reversed ? max(z, w.mul(eps)) : min(z, w.mul(1 - eps)));
/** The depth to write for something at view-space z (negative in front of the eye). */
export const depthOfViewZ = (viewZ: TslVal, near: Node | TslVal, far: Node | TslVal): TslVal =>
  depthDir.reversed
    ? clamp(viewZToReversedPerspectiveDepth(viewZ, near as TslVal, far as TslVal) as unknown as TslVal, 1e-5, 1.0)
    : clamp(viewZToPerspectiveDepth(viewZ, near as TslVal, far as TslVal) as unknown as TslVal, 0.0, 0.99999);

/**
 * `polygonOffsetUnits` for a surface laid on another one. A unit is one step of the depth picture, and those steps are now about a thousand times finer
 * at the distances that matter, so a pull of -3 would do nothing. Times 1000 it is the same pull as before at 1 to 2 km, and a few centimetres close by.
 */
export const offsetUnits = (units: number): number => (wanted ? units * 1000 : units);
