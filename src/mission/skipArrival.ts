// Where a flight skipped ahead with Shift+N, or started in the air near its target, comes to life: short of the target, outside the reach of every hostile missile site and warship
// (and of enemy fighters where there is room for that), on the pilot's own side of the target and as near his attack direction as that allows.
// Pure: no browser, no clock, no dice.

import { SAM_CATALOG, type GroundTarget } from '../sim';

export interface Place { x: number; y: number }
export interface ReachCircle extends Place { radiusM: number }

/** Spare room outside every missile circle: launchers drive on while the leg is skipped, and the pilot needs time to look around. */
export const SKIP_MARGIN_M = 10_000;
/** The TSR-2 flies its last leg low, so it starts it at least this far out. More than the 65 km inside which Shift+N means "home". */
export const LOW_RUN_MIN_M = 70_000;
/** A skip that saves less than this is not worth making. */
export const SKIP_WORTH_M = 8_000;
/** The TSR-2 arrives this low, at this speed (m/s), with terrain following flying it. */
export const LOW_ARRIVAL_FT = 200;
export const LOW_ARRIVAL_MS = 245;
/** Terrain following does not work without the flight assist, so the pilot who flies without it gets room to take over. */
const LOW_UNASSISTED_FT = 1000;
const FT_M = 0.3048;
/** Guns and shoulder-fired missiles round anything hostile on the ground that is not a missile site. */
const SMALL_ARMS_M = 6_000;
/** How far ahead the arrival looks for rising ground. */
const LOOK_M = 5_000;
const STEP_M = 3_000;

export interface SkipArrivalQuery {
  from: Place;
  target: Place;
  /** The briefed initial point: it gives the attack direction. */
  ip: Place;
  /** Never nearer to the target than this. */
  minM: number;
  /** Must be cleared, with the margin. */
  missiles: ReadonlyArray<ReachCircle>;
  /** Cleared too if any place allows it. */
  fighters: ReadonlyArray<ReachCircle>;
  groundAt: (x: number, y: number) => number;
}

export interface SkipArrival extends Place { headingRad: number; targetM: number }

const outside = (x: number, y: number, circles: ReadonlyArray<ReachCircle>, marginM: number): boolean =>
  circles.every((c) => Math.hypot(x - c.x, y - c.y) >= c.radiusM + marginM);

/** Highest ground (sea counts as zero) in a strip along the first `lengthM` of a heading. */
export function highestAhead(groundAt: (x: number, y: number) => number, at: Place, headingRad: number, lengthM: number): number {
  const sx = Math.sin(headingRad);
  const sy = Math.cos(headingRad);
  let top = 0;
  for (let d = 0; d <= lengthM; d += 100) {
    for (const side of [-150, 0, 150]) top = Math.max(top, groundAt(at.x + sx * d + sy * side, at.y + sy * d - sx * side));
  }
  return top;
}

/** How far everything hostile on the ground and at sea can shoot. */
export function missileReach(ground: ReadonlyArray<GroundTarget>): ReachCircle[] {
  return ground
    .filter((g) => !g.destroyed && !g.type.scoring && g.type.faction !== 'nato' && !g.bridge)
    .map((g) => ({ x: g.pos.x, y: g.pos.y, radiusM: SAM_CATALOG[g.type.id]?.maxRangeM ?? SMALL_ARMS_M }));
}

/** Nearest to the target a flight may come to life: the TSR-2 has its low run, the others their briefed initial point. */
export function arrivalMinM(low: boolean, ip: Place, target: Place): number {
  return low ? LOW_RUN_MIN_M : Math.max(20_000, Math.hypot(ip.x - target.x, ip.y - target.y));
}

/** Height above the sea for a low arrival: clear of the ground just ahead, or of the next five kilometres when the pilot has to fly it himself. */
export function lowArrivalAltitudeM(groundAt: (x: number, y: number) => number, at: Place, headingRad: number, terrainFollowing: boolean): number {
  return highestAhead(groundAt, at, headingRad, terrainFollowing ? 800 : LOOK_M) + (terrainFollowing ? LOW_ARRIVAL_FT : LOW_UNASSISTED_FT) * FT_M;
}

/** The arrival point, or null when no place that is safe would bring the pilot usefully nearer. */
export function chooseSkipArrival(q: SkipArrivalQuery): SkipArrival | null {
  const { target, from } = q;
  const fromM = Math.hypot(from.x - target.x, from.y - target.y);
  const axisFrom = Math.hypot(q.ip.x - target.x, q.ip.y - target.y) > 1_000 ? q.ip : from;
  const axis = Math.atan2(axisFrom.x - target.x, axisFrom.y - target.y);
  const search = (circles: ReadonlyArray<ReachCircle>): SkipArrival | null => {
    let best: SkipArrival | null = null;
    let bestCost = Infinity;
    for (let deg = -90; deg <= 90; deg += 10) {
      const bearing = axis + (deg * Math.PI) / 180;
      for (let d = q.minM; d <= fromM - SKIP_WORTH_M; d += STEP_M) {
        // Ten degrees off the briefed direction weighs as much as six kilometres more to fly.
        const cost = d + Math.abs(deg) * 600;
        if (cost >= bestCost) break;
        const x = target.x + Math.sin(bearing) * d;
        const y = target.y + Math.cos(bearing) * d;
        if (!outside(x, y, circles, SKIP_MARGIN_M)) continue;
        const headingRad = bearing + Math.PI;
        // Not at the foot of a mountain wall: each metre of rise ahead weighs as much as forty metres of flying.
        // A slope right in front counts more: the jet would have to start high above it.
        const here = Math.max(0, q.groundAt(x, y));
        const slope = Math.max(0, highestAhead(q.groundAt, { x, y }, headingRad, 800) - here - 20) * 150;
        if (cost + slope >= bestCost) continue;
        const total = cost + slope + Math.max(0, highestAhead(q.groundAt, { x, y }, headingRad, LOOK_M) - here - 100) * 40;
        if (total >= bestCost) continue;
        bestCost = total;
        best = { x, y, headingRad: Math.atan2(target.x - x, target.y - y), targetM: d };
      }
    }
    return best;
  };
  return search([...q.missiles, ...q.fighters]) ?? search(q.missiles);
}
