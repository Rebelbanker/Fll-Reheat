import { CONTACT_MEMORY_S } from '../ai/senses';
import type { GroundKind } from '../combat/groundTargets';
import { trailSightFactor } from '../contrails';
import { DEG, dot, length, normalize, qRotateInv, scale, sub, type Quat, type Vec3 } from '../vec';
import { K_OPTICAL, lineOfSight, type LosTerrain } from './lineOfSight';
import { daylightVisualFactor, visualSizeFactor } from './observe';
import { transmission, type AtmosphereField } from './transmission';

// The padlock follows a target with the pilot's own eyes (ADR-114), so it only holds what those eyes could see. When the target goes behind
// a mountain, into cloud, under the nose or too far away, the head stays on the place where it should be for as long as an enemy pilot
// remembers a contact, and then the padlock lets go. Pure and deterministic. The distances are estimates.

export type PadlockBlock = 'terrain' | 'cloud' | 'range' | 'airframe' | 'glare';

export interface PadlockTarget {
  id: string;
  pos: Vec3;
  vel: Vec3;
  /** What lies on the ground or at sea; missing for an aircraft. */
  ground?: { kind: GroundKind; lengthM: number };
  visualAreaM2?: number;
  reheat?: boolean;
  /** How plainly its condensation trail shows it, 0..1. */
  contrail?: number;
}

export interface PadlockScene { los: LosTerrain | null; air: AtmosphereField | null; sunDir: Vec3 }

/** A fighter-sized aircraft by day, for somebody who knows where to look. */
const AIRCRAFT_M = 16_000;
/** A lone truck or tank, and the most for a ship or an airfield. */
const VEHICLE_M = 9_000;
const LARGE_M = 40_000;
/** The head turns this far to the side and this far down (cockpitView.ts); past that the aircraft is in the way. */
const REAR_BLIND_DEG = 40;
const BELLY_DEG = -35;
/** Less light than this from the target, and it is lost in the murk. */
const MURK = 0.12;
/** As close to the sun as enemy pilots are dazzled, 14 degrees; from there on they see less than half as far. */
const SUN_COS = 0.97;
const LOOK_EVERY_S = 0.2;

export function padlockRangeM(t: PadlockTarget, sunZ: number): number {
  const day = daylightVisualFactor(sunZ, Boolean(t.reheat));
  if (t.ground) return Math.min(LARGE_M, Math.max(VEHICLE_M, t.ground.lengthM * 250)) * day;
  return AIRCRAFT_M * day * visualSizeFactor(t.visualAreaM2) * trailSightFactor(sunZ, t.contrail);
}

/** What keeps the pilot from seeing it, or null when it is in sight. `easy` leaves only the ground in the way. */
export function padlockBlockedBy(viewer: { pos: Vec3; q: Quat }, t: PadlockTarget, scene: PadlockScene, easy = false): PadlockBlock | null {
  const to = sub(t.pos, viewer.pos);
  const range = length(to);
  if (range < 1) return null;
  if (!easy) {
    const dir = scale(to, 1 / range);
    const body = qRotateInv(viewer.q, dir);
    const clampUnit = (v: number): number => Math.max(-1, Math.min(1, v));
    if (Math.acos(clampUnit(-body.x)) / DEG < REAR_BLIND_DEG || Math.asin(clampUnit(-body.z)) / DEG < BELLY_DEG) return 'airframe';
    const max = padlockRangeM(t, scene.sunDir.z);
    if (range > max) return 'range';
    if (!t.ground && range > max * 0.45 && scene.sunDir.z > 0.05 && dot(dir, normalize(scene.sunDir)) > SUN_COS) return 'glare';
    if (scene.air && transmission(scene.air, viewer.pos, t.pos, 'visible').t < MURK) return 'cloud';
  }
  // Aim a little above the ground, or the target's own field hides it.
  const at = t.ground ? { ...t.pos, z: t.pos.z + 4 } : t.pos;
  return scene.los && !lineOfSight(scene.los, viewer.pos, at, { k: K_OPTICAL }).clear ? 'terrain' : null;
}

export type PadlockResult =
  | { state: 'held' | 'searching'; at: Vec3 }
  | { state: 'lost'; why: PadlockBlock; seen: boolean };

/** One target at a time; a new target starts afresh. */
export class PadlockEyes {
  private id: string | null = null;
  private lookIn = 0;
  private unseenS = Infinity;
  private last: { pos: Vec3; vel: Vec3 } | null = null;
  private why: PadlockBlock | null = null;

  reset(): void {
    this.id = null;
  }

  step(dt: number, viewer: { pos: Vec3; q: Quat }, t: PadlockTarget, scene: PadlockScene, easy = false): PadlockResult {
    if (t.id !== this.id) {
      this.id = t.id;
      this.lookIn = 0;
      this.last = null;
    }
    this.lookIn -= dt;
    if (this.lookIn <= 0) {
      this.lookIn = LOOK_EVERY_S;
      this.why = padlockBlockedBy(viewer, t, scene, easy);
    }
    if (!this.why) {
      this.unseenS = 0;
      this.last = { pos: { ...t.pos }, vel: { ...t.vel } };
      return { state: 'held', at: t.pos };
    }
    this.unseenS += dt;
    if (!this.last || this.unseenS > CONTACT_MEMORY_S) {
      const seen = this.last !== null;
      this.reset();
      return { state: 'lost', why: this.why, seen };
    }
    const s = this.unseenS;
    const { pos, vel } = this.last;
    return { state: 'searching', at: { x: pos.x + vel.x * s, y: pos.y + vel.y * s, z: pos.z + vel.z * s } };
  }
}

/** For the message when it lets go. */
export const PADLOCK_WHY: Record<PadlockBlock, string> = {
  terrain: 'behind high ground',
  cloud: 'in cloud or haze',
  range: 'too far away to see',
  airframe: 'hidden by our own aircraft',
  glare: 'lost in the sun',
};
