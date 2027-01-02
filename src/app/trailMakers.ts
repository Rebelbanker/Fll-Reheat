import { PLAYER, engineHeat, qRotate, racetrackState, registeredAircraftSpec, smokeOutlook, sootOf, type CombatTarget, type Engagement, type SimState, type TrailMaker, type Vec3Tuple } from '../sim';

// Who leaves a trail in the sky: the player and every aircraft of the engagement that is flying. Smoky engines leave a second one of soot.

/** Side view of a fighter, m2: trails go by the size of the aircraft that makes them. */
const FIGHTER_SIDE_M2 = 35;

/** The smoke stays closer together than the ice, which fills the whole wake. */
const SMOKE_SIZE = 0.35;
/** One step of the simulation, s. */
const STEP_S = 0.01;

/** Engines side by side in the tail make one trail, engines out on the wings one each. */
function smokeFrom(exhaustM: readonly Vec3Tuple[]): readonly Vec3Tuple[] {
  const n = exhaustM.length;
  if (n < 2 || Math.max(...exhaustM.map((p) => Math.abs(p[1]))) > 2) return exhaustM;
  const mean = (k: 0 | 1 | 2): number => exhaustM.reduce((sum, p) => sum + p[k], 0) / n;
  return [[mean(0), mean(1), mean(2)]];
}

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
    const air = t.data.airframe ?? registeredAircraftSpec(t.data.id);
    const soot = sootOf(air?.visual);
    if (!air || !soot) continue;
    const speed = Math.hypot(e.vel.x, e.vel.y, e.vel.z);
    // Some pilots ask for reheat from engines that have none.
    const { dryThrustSeaLevelN: dryN, reheatThrustSeaLevelN: wetN, engineCount } = air.propulsion;
    const look = smokeOutlook(soot, dryN * engineCount, e.engine.power, wetN > dryN * 1.02 ? e.engine.reheat : 0, e.pos.z, speed);
    const from = smokeFrom(air.visual!.exhaustM);
    for (const [i, [fwd, right, down]] of from.entries()) {
      const at = qRotate(e.q, { x: fwd, y: right, z: down });
      yield {
        id: `${t.id}:smoke${i}`, vel: e.vel, power: e.engine.power, reheat: e.engine.reheat, size: SMOKE_SIZE * sizeOf(e.signatures?.visual?.presentedAreaM2?.side),
        // The jet is drawn up to one step behind where it is: start that much later, or the smoke shows in front of the nozzles.
        pos: { x: e.pos.x + at.x - e.vel.x * STEP_S, y: e.pos.y + at.y - e.vel.y * STEP_S, z: e.pos.z + at.z - e.vel.z * STEP_S },
        smoke: () => ({ ...look, strength: look.strength / from.length }),
      };
    }
  }
}
