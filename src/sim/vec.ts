// Small vector and quaternion helpers for the simulation core.
// Everything is plain numbers (64-bit doubles). No DOM and no three.js in src/sim.
//
// World axes: x east, y north, z up (metres, true north).
// Body axes:  x forward, y right, z down (the usual aerospace convention).
// A Quat q rotates body-axis vectors into world-axis vectors.

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface Quat {
  w: number;
  x: number;
  y: number;
  z: number;
}

export const DEG = Math.PI / 180;
export const G0 = 9.80665;

export const vec = (x = 0, y = 0, z = 0): Vec3 => ({ x, y, z });
export const add = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
export const sub = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
export const scale = (a: Vec3, s: number): Vec3 => ({ x: a.x * s, y: a.y * s, z: a.z * s });
export const dot = (a: Vec3, b: Vec3): number => a.x * b.x + a.y * b.y + a.z * b.z;
export const cross = (a: Vec3, b: Vec3): Vec3 => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});
export const length = (a: Vec3): number => Math.hypot(a.x, a.y, a.z);
export const normalize = (a: Vec3): Vec3 => {
  const l = length(a);
  return l < 1e-12 ? { x: 0, y: 0, z: 0 } : scale(a, 1 / l);
};
/** a + b * s */
export const madd = (a: Vec3, b: Vec3, s: number): Vec3 => ({
  x: a.x + b.x * s,
  y: a.y + b.y * s,
  z: a.z + b.z * s,
});
export const lerpVec = (a: Vec3, b: Vec3, t: number): Vec3 => madd(scale(a, 1 - t), b, t);

export const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const smoothstep = (edge0: number, edge1: number, x: number): number => {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
};

export const qIdentity = (): Quat => ({ w: 1, x: 0, y: 0, z: 0 });

export const qMul = (a: Quat, b: Quat): Quat => ({
  w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
  x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
  y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
  z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
});

export const qNormalize = (q: Quat): Quat => {
  const l = Math.hypot(q.w, q.x, q.y, q.z);
  return l < 1e-12 ? qIdentity() : { w: q.w / l, x: q.x / l, y: q.y / l, z: q.z / l };
};

export const qConj = (q: Quat): Quat => ({ w: q.w, x: -q.x, y: -q.y, z: -q.z });

/** Rotate a body-frame vector into the world frame. */
export const qRotate = (q: Quat, v: Vec3): Vec3 => {
  const ux = q.x;
  const uy = q.y;
  const uz = q.z;
  // t = 2 * (u x v)
  const tx = 2 * (uy * v.z - uz * v.y);
  const ty = 2 * (uz * v.x - ux * v.z);
  const tz = 2 * (ux * v.y - uy * v.x);
  return {
    x: v.x + q.w * tx + (uy * tz - uz * ty),
    y: v.y + q.w * ty + (uz * tx - ux * tz),
    z: v.z + q.w * tz + (ux * ty - uy * tx),
  };
};

/** Rotate a world-frame vector into the body frame. */
export const qRotateInv = (q: Quat, v: Vec3): Vec3 => qRotate(qConj(q), v);

/** Time derivative of q for a body-frame angular velocity (rad/s). */
export const qDerivative = (q: Quat, wBody: Vec3): Quat => {
  const r = qMul(q, { w: 0, x: wBody.x, y: wBody.y, z: wBody.z });
  return { w: 0.5 * r.w, x: 0.5 * r.x, y: 0.5 * r.y, z: 0.5 * r.z };
};

/** Build a quaternion from the three body axes expressed in world coordinates (a proper rotation). */
export const qFromBasis = (fx: Vec3, ry: Vec3, dz: Vec3): Quat => {
  const m00 = fx.x, m01 = ry.x, m02 = dz.x;
  const m10 = fx.y, m11 = ry.y, m12 = dz.y;
  const m20 = fx.z, m21 = ry.z, m22 = dz.z;
  const trace = m00 + m11 + m22;
  let q: Quat;
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1);
    q = { w: 0.25 / s, x: (m21 - m12) * s, y: (m02 - m20) * s, z: (m10 - m01) * s };
  } else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    q = { w: (m21 - m12) / s, x: 0.25 * s, y: (m01 + m10) / s, z: (m02 + m20) / s };
  } else if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    q = { w: (m02 - m20) / s, x: (m01 + m10) / s, y: 0.25 * s, z: (m12 + m21) / s };
  } else {
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
    q = { w: (m10 - m01) / s, x: (m02 + m20) / s, y: (m12 + m21) / s, z: 0.25 * s };
  }
  return qNormalize(q);
};
