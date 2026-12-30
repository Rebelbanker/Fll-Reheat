import { length, normalize, qRotateInv, sub, type Quat, type Vec3 } from '../vec';

// Pure warhead / SAM burst geometry helpers extracted from Engagement.

export interface SamBurstGeometry {
  burstBody: Vec3;
  axisBody: Vec3;
  relSpeed: number;
}

/** Compute body-frame burst vector, warhead spray axis, and relative speed for a SAM proximity/contact hit. */
export function computeSamBurstGeometry(
  q: Quat,
  targetPos: Vec3,
  targetVel: Vec3,
  e: { pos: Vec3; vel?: Vec3; rel?: Vec3 },
): SamBurstGeometry {
  const burstBody = qRotateInv(q, e.rel ?? sub(e.pos, targetPos));
  const lenB = length(burstBody);
  const relVel = e.vel ? sub(e.vel, targetVel) : null;
  // Warhead fragments fly square to the missile's axis; without a velocity, use a vector square to the line to the burst.
  const ortho = lenB > 1e-4
    ? normalize(Math.abs(burstBody.x) < 0.85 * lenB ? { x: -burstBody.z, y: 0, z: burstBody.x } : { x: 0, y: -burstBody.z, z: burstBody.y })
    : { x: 1, y: 0, z: 0 };
  const moving = relVel && length(relVel) > 1e-4;
  return {
    burstBody,
    axisBody: moving ? qRotateInv(q, normalize(relVel)) : ortho,
    relSpeed: moving ? length(relVel) : 600,
  };
}
