// What an AI fighter decides (AI overhaul stage 3): which target is worth most, when to leave, where to put the nose, and whether a
// controller should send him at all. Pure functions; the pilot's state and flying are in combat/fighterAi.ts.
import { add, clamp, dot, length, normalize, scale, sub, type Vec3 } from '../vec';
import type { FighterStyle } from './doctrine';

// ---- Which target ----

export interface TargetWorthInput {
  style: FighterStyle;
  isFighter: boolean;
  isHighValue: boolean;
  rangeM: number;
  /** The enemy's nose is on me and he is close enough to hurt me. */
  threatensMe: boolean;
  /** My wingman or leader is already on this one. */
  mateTarget: boolean;
  /** Pairs that attack together (Soviet drill) rather than split targets. */
  pairAttacks: boolean;
  /** I could not close it: it is going away at least as fast as I can go. */
  hopelessChase: boolean;
  /** It is under its own side's surface-to-air missiles. */
  underEnemySams: boolean;
  /** Distance of the target beyond the area I am defending, as a fraction of how far I may go. */
  leashUse: number;
}

/** A multiplier on a target's distance-based score. Lower scores are chosen. */
export function targetWorth(i: TargetWorthInput): number {
  let k = i.isHighValue ? i.style.prefers.highValue : i.isFighter ? i.style.prefers.fighter : i.style.prefers.other;
  if (i.threatensMe) k *= 0.55;
  if (i.mateTarget && i.pairAttacks) k *= 0.7;
  if (i.hopelessChase) k *= 1.8;
  if (i.underEnemySams) k *= 1.9;
  if (i.leashUse > 0.8) k *= 1 + (i.leashUse - 0.8) * 2.5;
  return k;
}

/** The enemy at `pos` moving `vel` is pointing at me (within `coneDeg`) from close enough to shoot. */
export function threatens(me: Vec3, enemyPos: Vec3, enemyVel: Vec3, rangeM = 8000, coneDeg = 35): boolean {
  const to = sub(me, enemyPos);
  const r = length(to);
  const v = length(enemyVel);
  if (r > rangeM || r < 1 || v < 50) return false;
  return dot(enemyVel, to) / (v * r) > Math.cos((coneDeg * Math.PI) / 180);
}

/** Going away so fast that it cannot be caught. `topMs` is the best speed the pursuer can make here. */
export function hopelessChase(me: Vec3, targetPos: Vec3, targetVel: Vec3, topMs: number): boolean {
  const to = sub(targetPos, me);
  const r = length(to);
  if (r < 6000) return false;
  return dot(targetVel, to) / r > topMs * 0.97;
}

// ---- Whether to stay ----

export interface StayInput {
  style: FighterStyle;
  /** Passes already made (each break-away counts one). */
  passesDone: number;
  /** Known enemy fighters and friendly fighters (including himself) close by. */
  enemies: number;
  friends: number;
  /** He has something that can hurt at a distance (a missile), not only a gun. */
  hasMissiles: boolean;
}

export type Leave = 'passes' | 'outnumbered' | 'no-missiles' | null;

export function reasonToLeave(i: StayInput): Leave {
  if (i.passesDone >= i.style.passes) return 'passes';
  if (i.enemies > i.friends * i.style.oddsLimit) return 'outnumbered';
  if (!i.hasMissiles && i.style.closeFight !== 'turn') return 'no-missiles';
  return null;
}

// ---- Where to put the nose ----

export type Pursuit = 'lead' | 'pure' | 'lag' | 'high yo-yo' | 'low yo-yo';

export interface PursuitInput {
  pos: Vec3;
  vel: Vec3;
  targetPos: Vec3;
  targetVel: Vec3;
  gunMuzzleMs: number;
  /** Speed below which turning costs more than it gains, m/s. */
  cornerMs: number;
}

/**
 * Pursuit by what the geometry needs: lead to shoot the gun, lag or a high yo-yo when about to overshoot, a low yo-yo when the
 * target is getting away in the turn, otherwise pure pursuit with a little lead.
 */
export function pursuit(i: PursuitInput): { aim: Vec3; kind: Pursuit; easeG: boolean } {
  const to = sub(i.targetPos, i.pos);
  const r = Math.max(1, length(to));
  const u = scale(to, 1 / r);
  const closing = -dot(sub(i.targetVel, i.vel), u);
  const speed = length(i.vel);
  const tSpeed = length(i.targetVel);
  const angleOff = speed > 1 && tSpeed > 1 ? Math.acos(clamp(dot(i.vel, i.targetVel) / (speed * tSpeed), -1, 1)) : 0;
  const lead = (s: number): Vec3 => add(i.targetPos, scale(i.targetVel, s));
  const easeG = speed < i.cornerMs;
  if (r < 1500 && closing > 90 && angleOff > 0.5) return { aim: { ...lead(-0.4), z: i.targetPos.z + Math.min(600, r * 0.5) }, kind: 'high yo-yo', easeG };
  if (r < 900 && closing > 60) return { aim: lead(-clamp(60 / Math.max(tSpeed, 60), 0.1, 0.8)), kind: 'lag', easeG };
  if (r > 1200 && r < 5000 && closing < 10 && angleOff > 0.35 && angleOff < 1.9) {
    return { aim: { ...lead(clamp(r / 900, 1, 3)), z: i.targetPos.z - Math.min(500, r * 0.18) }, kind: 'low yo-yo', easeG };
  }
  if (r < 900) return { aim: lead(clamp(r / i.gunMuzzleMs, 0.15, 2.5)), kind: 'lead', easeG };
  return { aim: lead(clamp(r / Math.max(speed * 2, 300), 0.2, 4)), kind: 'pure', easeG };
}

/** Against a heat seeker still a long way off, running from it beats turning into it. */
export function dragNotBreak(me: Vec3, missilePos: Vec3 | null | undefined, isIr: boolean): boolean {
  return Boolean(isIr && missilePos && length(sub(missilePos, me)) > 3500);
}

/** A point to run to, directly away from `from`. */
export function awayFrom(me: Vec3, from: Vec3, distM: number): Vec3 {
  const flat = { x: me.x - from.x, y: me.y - from.y, z: 0 };
  const d = length(flat) > 1 ? normalize(flat) : { x: 0, y: 1, z: 0 };
  return { x: me.x + d.x * distM, y: me.y + d.y * distM, z: me.z };
}

// ---- Whether the controller should send him ----

export interface InterceptInput {
  pos: Vec3;
  homePos: Vec3;
  targetPos: Vec3;
  targetVel: Vec3;
  /** Best closing speed he can make, m/s. */
  dashMs: number;
  fuelKg: number;
  bingoKg: number;
  dashBurnKgS: number;
}

/** Seconds to meet a target flying straight on, at the best speed; null if it can never be reached. */
export function timeToIntercept(pos: Vec3, targetPos: Vec3, targetVel: Vec3, dashMs: number): number | null {
  const px = targetPos.x - pos.x;
  const py = targetPos.y - pos.y;
  const a = targetVel.x ** 2 + targetVel.y ** 2 - dashMs ** 2;
  const b = 2 * (px * targetVel.x + py * targetVel.y);
  const c = px * px + py * py;
  if (c < 1) return 0;
  if (Math.abs(a) < 1e-6) return b < 0 ? -c / b : null;
  const disc = b * b - 4 * a * c;
  if (disc < 0) return null;
  const roots = [(-b - Math.sqrt(disc)) / (2 * a), (-b + Math.sqrt(disc)) / (2 * a)].filter((t) => t > 0);
  return roots.length ? Math.min(...roots) : null;
}

/** Can he get there, fight and still get home? A controller does not send a fighter after what it cannot catch. */
export function interceptFeasible(i: InterceptInput): boolean {
  // Anything already close can be engaged whatever its speed (a head-on or crossing chance).
  if (Math.hypot(i.targetPos.x - i.pos.x, i.targetPos.y - i.pos.y) < 20_000) return true;
  const t = timeToIntercept(i.pos, i.targetPos, i.targetVel, i.dashMs);
  if (t === null || t > 900) return false;
  const meetX = i.targetPos.x + i.targetVel.x * t;
  const meetY = i.targetPos.y + i.targetVel.y * t;
  const homeS = Math.hypot(meetX - i.homePos.x, meetY - i.homePos.y) / 240;
  // Home at cruise burns about a third of a dash.
  const need = i.dashBurnKgS * t + (i.dashBurnKgS / 3) * homeS;
  return need <= i.fuelKg - i.bingoKg * 0.6;
}

// ---- Hiding behind the ground ----

/** Does the ground stand between the two points? Sampled along the straight line. */
export function groundBlocks(from: Vec3, to: Vec3, groundAt: (x: number, y: number) => number): boolean {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dist = Math.hypot(dx, dy);
  // Coarse near the far end, fine near the hider, where a ridge does the most good.
  const n = Math.min(40, Math.max(8, Math.round(dist / 800)));
  for (let k = 1; k < n; k++) {
    const f = 1 - ((n - k) / n) ** 2;
    if (groundAt(from.x + dx * f, from.y + dy * f) > from.z + (to.z - from.z) * f) return true;
  }
  return false;
}

/**
 * A nearby low point that the ground hides from `threat` (a radar, or the shooter holding it on one). Tries headings from abeam to
 * directly away; null when the ground offers nothing, and the pilot then breaks as before.
 */
export function maskingPoint(me: Vec3, threat: Vec3, groundAt: (x: number, y: number) => number, side: number, heightM = 100): Vec3 | null {
  const away = Math.atan2(me.x - threat.x, me.y - threat.y);
  const s = side >= 0 ? 1 : -1;
  for (const distM of [2000, 4000]) {
    for (const off of [90 * s, -90 * s, 55 * s, -55 * s, 0, 125 * s, -125 * s]) {
      const h = away + (off * Math.PI) / 180;
      const x = me.x + Math.sin(h) * distM;
      const y = me.y + Math.cos(h) * distM;
      const p = { x, y, z: Math.max(0, groundAt(x, y)) + heightM };
      if (p.z < me.z + 150 && groundBlocks(threat, p, groundAt)) return p;
    }
  }
  return null;
}
