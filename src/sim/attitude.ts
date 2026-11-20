import { Quat, Vec3, cross, normalize, qFromBasis, qRotate, scale, add, dot } from './vec';

/** Heading is clockwise from true north in radians, pitch is nose up positive, roll is right wing down positive. */
export interface Euler {
  heading: number;
  pitch: number;
  roll: number;
}

/** The three body axes (forward, right, down) expressed in world coordinates. */
export interface BodyAxes {
  f: Vec3;
  r: Vec3;
  d: Vec3;
}

export function bodyAxes(q: Quat): BodyAxes {
  return {
    f: qRotate(q, { x: 1, y: 0, z: 0 }),
    r: qRotate(q, { x: 0, y: 1, z: 0 }),
    d: qRotate(q, { x: 0, y: 0, z: 1 }),
  };
}

export function attitudeFromEuler(heading: number, pitch: number, roll: number): Quat {
  const f: Vec3 = {
    x: Math.sin(heading) * Math.cos(pitch),
    y: Math.cos(heading) * Math.cos(pitch),
    z: Math.sin(pitch),
  };
  // Right-hand direction for zero roll: horizontal, 90 degrees clockwise from the nose.
  const r0: Vec3 = normalize({ x: f.y, y: -f.x, z: 0 });
  const d0 = cross(f, r0);
  const cr = Math.cos(roll);
  const sr = Math.sin(roll);
  const r = add(scale(r0, cr), scale(d0, sr));
  const d = add(scale(d0, cr), scale(r0, -sr));
  return qFromBasis(f, r, d);
}

export function eulerFromQuat(q: Quat): Euler {
  const { f, r } = bodyAxes(q);
  const heading = Math.atan2(f.x, f.y);
  const pitch = Math.asin(Math.max(-1, Math.min(1, f.z)));
  // Horizontal right vector and the matching "down" vector for zero roll.
  const horiz = Math.hypot(f.x, f.y);
  let roll = 0;
  if (horiz > 1e-6) {
    const r0: Vec3 = normalize({ x: f.y, y: -f.x, z: 0 });
    const d0 = cross(f, r0);
    roll = Math.atan2(dot(r, d0), dot(r, r0));
  }
  return { heading: heading < 0 ? heading + 2 * Math.PI : heading, pitch, roll };
}
