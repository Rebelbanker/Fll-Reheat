// The ONE place where simulation axes are converted to three.js axes.
//   sim world:  x east, y north, z up          ->  three: (east, up, -north)   (x right, y up, z towards the viewer)
//   sim body:   x forward, y right, z down      ->  model: (right, up, -forward)
import { Matrix4, Quaternion, Vector3 } from 'three';
import { bodyAxes, type Quat, type Vec3 } from '../sim';

export const toThree = (v: Vec3, out = new Vector3()): Vector3 => out.set(v.x, v.z, -v.y);

/**
 * Where something is at the moment being drawn, in Three.js axes: `ahead` seconds (usually a little negative) along its way from the last
 * simulation step. The drawing and any camera that follows the same thing must both use this: a fast jet covers 2 to 4 m in one step, and
 * a camera that took the plain position would see it jump back and forth by that much.
 */
export const toThreeAt = (p: Vec3, v: Vec3, ahead: number, out = new Vector3()): Vector3 => out.set(p.x + v.x * ahead, p.z + v.z * ahead, -(p.y + v.y * ahead));

/** A point given in body axes (forward, right, down) as a point in model axes. */
export const bodyToModel = (x: number, y: number, z: number, out = new Vector3()): Vector3 => out.set(y, -z, -x);

const m = new Matrix4();
const ax = new Vector3();
const ay = new Vector3();
const az = new Vector3();

/** Orientation of the aircraft model (x right, y up, -z forward) in three.js world axes. */
export function modelOrientation(q: Quat, out = new Quaternion()): Quaternion {
  const b = bodyAxes(q);
  toThree(b.r, ax);
  toThree({ x: -b.d.x, y: -b.d.y, z: -b.d.z }, ay);
  toThree({ x: -b.f.x, y: -b.f.y, z: -b.f.z }, az);
  m.makeBasis(ax, ay, az);
  return out.setFromRotationMatrix(m);
}
