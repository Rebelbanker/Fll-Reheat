import type { Engagement } from '../sim';
import type { RollingGuest } from '../render/wheelEffects';

/** How far the middle of a fighter stands over its wheels, and the height below which one that is landing is looked at (metres). */
const STANDS_M = 3.6;
const LOW_M = 60;

/** The other aircraft that are on a runway or just above one, for what their wheels throw up. */
export function* makeRollingGuests(eng: Engagement, groundAt: (x: number, y: number) => number): Iterable<RollingGuest> {
  for (const t of eng.targets) {
    if (t.down || t.landed || t.fall) continue;
    const { pos, vel } = t.entity;
    if (Math.hypot(vel.x, vel.y) < 5) continue;
    const groundZ = groundAt(pos.x, pos.y);
    const up = pos.z - groundZ;
    if (up > LOW_M || groundZ < 0.5) continue;
    yield { id: t.id, pos, vel, groundZ, rolling: up < (t.baseTraffic?.gearLiftM ?? STANDS_M) + 0.3 };
  }
}
