import { PLAYER, engineHeat, racetrackState, type CombatTarget, type Engagement, type SimState, type TrailMaker } from '../sim';

// Who leaves a trail in the sky: the player and every aircraft of the engagement that is flying.

/** Side view of a fighter, m2: trails go by the size of the aircraft that makes them. */
const FIGHTER_SIDE_M2 = 35;

const sizeOf = (sideM2: number | undefined): number => Math.min(Math.max(Math.sqrt((sideM2 ?? FIGHTER_SIDE_M2) / FIGHTER_SIDE_M2), 0.8), 2.6);

/** An aircraft going round its racetrack was doing so long before the flight began. The others have only just taken off, or were doing who knows what. */
function before(t: CombatTarget): TrailMaker['before'] {
  if (t.takeoff || t.landing || t.baseTraffic || t.cas || t.externalPilot) return undefined;
  const v = t.entity.vel;
  const speed = Math.hypot(v.x, v.y, v.z);
  const on = racetrackState(t.track, t.s, speed).pos;
  if (Math.hypot(on.x - t.entity.pos.x, on.y - t.entity.pos.y, on.z - t.entity.pos.z) > 500) return undefined;
  return (agoS) => racetrackState(t.track, t.s - speed * agoS, speed);
}

export function* makeTrailMakers(eng: Engagement, me: SimState): Iterable<TrailMaker> {
  if (!me.crashed && !me.data.weightOnWheels) {
    const heat = engineHeat(me.engines);
    yield { id: PLAYER, pos: me.pos, vel: me.vel, power: heat.power, reheat: heat.reheat, size: 1 };
  }
  for (const t of eng.targets) {
    if (t.down || t.landed || t.fall) continue;
    const e = t.entity;
    yield {
      id: t.id, pos: e.pos, vel: e.vel, power: e.engine.power, reheat: e.engine.reheat, size: sizeOf(e.signatures?.visual?.presentedAreaM2?.side),
      get before() { return before(t); },
    };
  }
}
