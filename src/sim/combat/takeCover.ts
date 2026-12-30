import type { Rng } from '../battle/rng';
import { K_OPTICAL, lineOfSight, type LosTerrain } from '../sensors/lineOfSight';
import { transmission, type AtmosphereField } from '../sensors/transmission';
import type { Vec3 } from '../vec';
import type { GroundTarget } from './groundTargets';

// How vehicles on the road behave under air attack (ADR-103): somebody sees or hears a jet coming in, the vehicles round him leave the road,
// anti-aircraft vehicles stop on the shoulder to cover them, and after repeated passes everybody stays off it for longer.

/** A halt this long is not a halt: the vehicle is out of fuel (or broken down) and cannot leave the road. */
const NO_FUEL_S = 1e5;
const AIR_DEFENCE = new Set(['zsu-23-4', 'btr-zd', 'sa-8-telar', 'sa-13-telar', 'm163-vads']);
export const isAirDefence = (typeId: string): boolean => AIR_DEFENCE.has(typeId);
export const canDrive = (g: GroundTarget): boolean => !g.destroyed && !g.brokenDown && (g.haltedRemainingS ?? 0) < NO_FUEL_S;

/** Off the road for the first scare (s), times the number of scares, up to this many. */
const COVER_S = [22, 38] as const;
const MOST_SCARES = 4;
/** One pass is one scare, and after this long without any they are forgotten. */
const ONE_PASS_S = 20;
const REMEMBER_S = 300;

/** Leave the road, or stay off it for longer. False if it cannot, or is busy with something else. */
export function takeCover(g: GroundTarget, rng: Rng): boolean {
  const tr = g.roadTrack;
  if (!tr || !canDrive(g) || (tr.mode !== 'road-march' && tr.mode !== 'rejoin-road' && tr.mode !== 'evade-air')) return false;
  if ((tr.scareMemoryS ?? 0) < REMEMBER_S - ONE_PASS_S) {
    tr.scares = Math.min(MOST_SCARES, (tr.scares ?? 0) + 1);
    tr.scareMemoryS = REMEMBER_S;
  }
  const holdS = (COVER_S[0] + rng.next() * (COVER_S[1] - COVER_S[0])) * tr.scares!;
  if (tr.mode === 'evade-air') {
    tr.evadeTimerS = Math.max(tr.evadeTimerS ?? 0, holdS);
    return true;
  }
  tr.mode = 'evade-air';
  tr.evadeTimerS = holdS;
  tr.offroadX = undefined;
  tr.offroadY = undefined;
  return true;
}

export interface WatchedJet { pos: Vec3; vel: Vec3; team: 'blue' | 'red' }

const LOOK_EVERY_S = 0.5;
/** How far off a low, fast jet is noticed from the road by day, and by its sound in the dark. */
const SEEN_M = 4_500;
const HEARD_M = 1_800;
/** Higher than this it is not coming for them. */
const TOO_HIGH_M = 1_500;
/** It is coming for them if it will pass this close. */
const PASS_M = 1_200;
/** One shout reaches these. */
const SHOUT_M = 400;
/** Drivers need this long to act on it. */
const REACT_S = [1.5, 5] as const;
const LOOKS_PER_JET = 6;

/** The air sentries of every column on the road. */
export class AirWatch {
  private nextLookS = 0;
  private readonly warned = new Map<string, number>();

  constructor(private readonly los: LosTerrain | null, private readonly rng: Rng) {}

  step(dt: number, ground: ReadonlyArray<GroundTarget>, jets: () => ReadonlyArray<WatchedJet>, dark: boolean, air: AtmosphereField | null): void {
    if (this.warned.size > 0) {
      for (const g of ground) {
        const left = this.warned.get(g.uid);
        if (left === undefined) continue;
        if (left > dt) { this.warned.set(g.uid, left - dt); continue; }
        this.warned.delete(g.uid);
        if (isAirDefence(g.type.id) || this.rng.chance(0.85)) takeCover(g, this.rng);
      }
    }
    this.nextLookS -= dt;
    if (this.nextLookS > 0) return;
    this.nextLookS = LOOK_EVERY_S;
    // Those who have been chased off the road again and again drive on whatever flies about, until something goes off.
    const drivers = ground.filter((g) => g.roadTrack && canDrive(g) && !this.warned.has(g.uid) && (g.roadTrack.scares ?? 0) < MOST_SCARES
      && (g.roadTrack.mode === 'road-march' || g.roadTrack.mode === 'rejoin-road' || g.roadTrack.mode === 'evade-air'));
    if (drivers.length === 0) return;
    const rangeM = dark ? HEARD_M : SEEN_M;
    for (const j of jets()) {
      const enemy = j.team === 'blue' ? 'soviet' : 'nato';
      const blind: GroundTarget[] = [];
      let looks = 0;
      for (const g of drivers) {
        if (looks >= LOOKS_PER_JET) break;
        if ((g.type.faction ?? 'soviet') !== enemy || this.warned.has(g.uid) || !isComing(j, g.pos, rangeM)) continue;
        if (blind.some((b) => near(b, g))) continue;
        const d = Math.hypot(j.pos.x - g.pos.x, j.pos.y - g.pos.y);
        if (!this.rng.chance(0.05 + 0.5 * (1 - d / rangeM))) continue;
        looks++;
        const eye = { x: g.pos.x, y: g.pos.y, z: g.pos.z + 2.5 };
        if ((this.los && !lineOfSight(this.los, eye, j.pos, { k: K_OPTICAL }).clear) || (!dark && transmission(air, eye, j.pos, 'visible').t < 0.08)) {
          blind.push(g);
          continue;
        }
        for (const o of drivers) {
          if (o.type.faction === g.type.faction && !this.warned.has(o.uid) && near(o, g)) this.warned.set(o.uid, REACT_S[0] + this.rng.next() * (REACT_S[1] - REACT_S[0]));
        }
      }
    }
  }
}

const near = (a: GroundTarget, b: GroundTarget): boolean => Math.hypot(a.pos.x - b.pos.x, a.pos.y - b.pos.y) <= SHOUT_M;

function isComing(j: WatchedJet, at: Vec3, rangeM: number): boolean {
  const dx = at.x - j.pos.x;
  const dy = at.y - j.pos.y;
  if (dx * dx + dy * dy > rangeM * rangeM || j.pos.z - at.z > TOO_HIGH_M) return false;
  const v2 = j.vel.x * j.vel.x + j.vel.y * j.vel.y;
  if (v2 < 900) return false;
  const t = (dx * j.vel.x + dy * j.vel.y) / v2;
  return t > 0 && Math.hypot(dx - j.vel.x * t, dy - j.vel.y * t) < PASS_M;
}
